// Loads supabase/schema.sql into a throwaway database on a real PostgreSQL and checks every rule
// as a customer (anon), a signed-in stranger and the owner. Supabase's auth/storage/realtime parts are stubbed.
// Run: npm test   (needs a PostgreSQL on TEST_DATABASE_URL, e.g. the one from `npm run db`)
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import pg from 'pg'

const base = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5433/postgres'
const dbName = `schema_test_${process.pid}`
const OWNER = '11111111-1111-1111-1111-111111111111'
const STRANGER = '22222222-2222-2222-2222-222222222222'
let root, db

const STUBS = `
do $$ begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;
-- Supabase grants everything to these roles by default; the schema must take that back.
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
grant usage on schema public to anon, authenticated;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated;
grant select, insert on storage.objects to anon, authenticated;
create publication supabase_realtime;
-- pg_net stand-in: records what would be sent instead of calling the internet.
create schema net;
create table net.calls (url text, params jsonb);
create function net.http_get(url text, params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
  returns bigint language sql as $$ insert into net.calls values (url, params); select 1::bigint $$;
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
  returns bigint language sql as $$ insert into net.calls values (url, body); select 1::bigint $$;
`

/** Runs one query as a Supabase role: 'anon', or 'authenticated' with a user id. */
async function as(role, sql, params = [], userId = '') {
  await db.query('begin')
  try {
    await db.query(`set local role ${role}`)
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId])
    const res = await db.query(sql, params)
    await db.query('commit')
    return res.rows
  } catch (e) {
    await db.query('rollback')
    throw e
  }
}
const anon = async (fn, ...args) => (await as('anon', `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) r`, args))[0].r
const owner = async (fn, ...args) => (await as('authenticated', `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) r`, args, OWNER))[0].r
const rejects = (p, message) => assert.rejects(p, (e) => { assert.match(e.message, message); return true })

before(async () => {
  root = new pg.Client(base)
  await root.connect()
  await root.query(`drop database if exists ${dbName}`)
  await root.query(`create database ${dbName} encoding 'UTF8' template template0 lc_collate 'C' lc_ctype 'C'`)
  db = new pg.Client(base.replace(/\/[^/]*$/, `/${dbName}`))
  await db.connect()
  await db.query(STUBS)
  await db.query(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
  await db.query(`insert into auth.users values ($1, 'owner@example.com'), ($2, 'someone@example.com')`, [OWNER, STRANGER])
  await db.query(`insert into public.admins (user_id) values ($1)`, [OWNER])
})
after(async () => {
  await db?.end()
  await root?.query(`drop database if exists ${dbName}`)
  await root?.end()
})

const product = async (name) => (await db.query(`select * from "Product" where name = $1`, [name])).rows[0]
const items = (...lines) => JSON.stringify(lines.map(([productId, quantity]) => ({ productId, quantity })))

test('customers cannot read private tables or call owner functions', async () => {
  for (const table of ['"Order"', '"OrderItem"', '"StoreSettings"', '"InventoryTransaction"', 'admins'])
    await rejects(as('anon', `select * from ${table}`), /permission denied/)
  await rejects(as('anon', `update "Product" set price = 1`), /permission denied/)
  await rejects(anon('admin_dashboard'), /permission denied/)
  await rejects(anon('apply_stock_changes', '[]', null), /permission denied/)
  assert.equal((await as('anon', `select count(*)::int n from "Product"`))[0].n, 24) // the menu itself is public
})

test('a signed-in account that is not the owner gets nothing', async () => {
  await rejects(as('authenticated', `select public.admin_dashboard()`, [], STRANGER), /sign in as the store owner/)
  await rejects(as('authenticated', `select public.admin_adjust_stock('[]', null)`, [], STRANGER), /sign in as the store owner/)
  assert.equal((await as('authenticated', `select count(*)::int n from "Order"`, [], STRANGER))[0].n, 0)
  await rejects(as('authenticated', `insert into storage.objects (bucket_id, name) values ('product-images', 'x.webp')`, [], STRANGER), /row-level security/)
  await as('authenticated', `insert into storage.objects (bucket_id, name) values ('product-images', 'x.webp')`, [], OWNER)
  assert.equal(await owner('admin_me'), 'owner@example.com')
})

test('store stays closed until room number and UPI ID are set', async () => {
  assert.equal((await anon('get_store')).store.isOpen, false)
  const maggi = await product('Maggi')
  await rejects(anon('create_order', 'Asha', '9876543210', items([maggi.id, 1])), /closed/)
  await rejects(owner('admin_set_open', true), /room number and your UPI ID/)
  await rejects(owner('admin_save_settings', { storeName: 'Snacks', roomNumber: '214', upiId: 'not a upi', isOpen: true }), /UPI ID like/)
  const s = await owner('admin_save_settings', { storeName: 'Snacks', roomNumber: '214', upiId: 'owner@okaxis', upiName: 'Owner', isOpen: false, lowStockThreshold: 5, minOrderValue: 0 })
  assert.equal(s.roomNumber, '214')
  await owner('admin_set_open', true)
  assert.equal((await anon('get_store')).store.isOpen, true)
})

test('checkout checks every input and takes prices from the database', async () => {
  const maggi = await product('Maggi') // ₹20, 7 in stock
  const oreo = await product('Oreo') // ₹20, 1 in stock
  await rejects(anon('create_order', 'A', '9876543210', items([maggi.id, 1])), /Enter your name/)
  await rejects(anon('create_order', 'Asha', '12345', items([maggi.id, 1])), /10-digit mobile/)
  await rejects(anon('create_order', 'Asha', '9876543210', '[]'), /cart is empty/)
  await rejects(anon('create_order', 'Asha', '9876543210', items([maggi.id, 51])), /cannot be ordered/)
  await rejects(anon('create_order', 'Asha', '9876543210', items([maggi.id, 1.5])), /cannot be ordered/)
  await rejects(anon('create_order', 'Asha', '9876543210', JSON.stringify([{ productId: maggi.id, quantity: 1, price: 1 }, { productId: 'nope', quantity: 1 }])), /no longer sold/)
  await rejects(anon('create_order', 'Asha', '9876543210', items([oreo.id, 2])), /Only 1 × Oreo left/)
  await rejects(anon('create_order', 'Asha', '9876543210', items([(await product('Bourbon')).id, 1])), /Bourbon is out of stock/)

  const { order, phone } = await anon('create_order', '  Asha  ', '+91 98765 43210', items([maggi.id, 2], [maggi.id, 1], [oreo.id, 1]))
  assert.equal(phone, '9876543210')
  assert.equal(order.customerName, 'Asha')
  assert.match(order.orderNumber, /^\d{3,}$/)
  assert.equal((await anon('track_order', `#${Number(order.orderNumber)}`, '9876543210')).orderNumber, order.orderNumber) // "#7" finds 007
  assert.equal(order.totalAmount, 3 * 20 + 20)
  assert.deepEqual(order.items.map((i) => [i.name, i.quantity]), [['Maggi', 3], ['Oreo', 1]])
  assert.deepEqual(order.payTo, { upiId: 'owner@okaxis', upiName: 'Owner' })
  assert.equal(order.pickup, null) // room number only once they say they've paid
  assert.equal((await product('Maggi')).stock, 7) // an unpaid order holds no stock
})

test('UPI payment: I have paid + UPI name places the order and shows the pickup room', async () => {
  const maggi = await product('Maggi')
  const { order } = await anon('create_order', 'Ravi', '9123456780', items([maggi.id, 1]))
  await rejects(anon('track_order', order.orderNumber, '9000000000'), /No order found/)
  await rejects(anon('submit_payment', order.orderNumber, '9123456780', ' '), /name shown on your UPI/)
  const sent = await anon('submit_payment', order.orderNumber.toLowerCase(), '9123456780', '  Ravi   Kumar ')
  assert.equal(sent.upiRef, 'Ravi Kumar')
  assert.equal(sent.orderStatus, 'PLACED')
  assert.ok(sent.paidAt)
  assert.equal(sent.pickup.roomNumber, '214')
  assert.equal(sent.payTo, null)
  await rejects(anon('submit_payment', order.orderNumber, '9123456780', 'Ravi K'), /no longer waiting/)

  const other = (await anon('create_order', 'Meera', '9988776655', items([maggi.id, 1]))).order
  assert.equal(other.pickup, null)

  const list = await owner('admin_orders', 'new', null, null, null, 1)
  assert.equal(list.orders.length, 1)
  assert.equal(list.counts.unpaid, 2) // Meera + the order from the checkout test
  const id = list.orders[0].id
  assert.equal(list.orders[0].upiRef, 'Ravi Kumar')
  assert.equal((await owner('admin_dashboard')).toPack, 1)
  assert.equal((await owner('admin_dashboard')).toConfirm, 1) // waiting to be accepted
  assert.equal((await owner('admin_analytics', null, null)).today.revenue, 0) // paid but not accepted: not a sale yet

  await owner('admin_set_status', id, 'READY')
  await rejects(owner('admin_set_status', id, 'PREPARING'), /cannot move/)
  await owner('admin_set_status', id, 'COMPLETED')
  assert.equal((await anon('track_order', order.orderNumber, '09123456780')).orderStatus, 'COMPLETED')
  await rejects(owner('admin_cancel_order', id, 'oops'), /can no longer be cancelled/)
  await rejects(owner('admin_cancel_order', (await owner('admin_orders', 'unpaid', null, null, 'Meera', 1)).orders[0].id, 'x'), /short reason/)

  const stats = await owner('admin_analytics', null, null)
  assert.equal(stats.today.revenue, 20)
  assert.equal(stats.bestSellers[0].name, 'Maggi')
  assert.equal(stats.daily.length, 30)
  assert.equal((await owner('admin_dashboard')).revenueToday, 20)
})

test('website orders: "I have paid" takes the items out of stock, cancelling puts back exactly that', async () => {
  const hell = await product('Hell') // 5 in stock
  const { order } = await anon('create_order', 'Neha', '9811111111', items([hell.id, 2]))
  assert.equal((await product('Hell')).stock, 5)
  await anon('submit_payment', order.orderNumber, '9811111111', 'Neha S')
  assert.equal((await product('Hell')).stock, 3)
  const id = (await owner('admin_orders', 'new', null, null, 'Neha', 1)).orders[0].id
  // Stock fixed by hand in between: putting back must still return only the 2 this order took.
  await owner('admin_adjust_stock', JSON.stringify([{ productId: hell.id, type: 'RESTOCK', delta: 10 }]), 'Bought a crate')
  await owner('admin_cancel_order', id, 'Customer changed their mind')
  assert.equal((await product('Hell')).stock, 15)
  const history = await owner('admin_stock_history', hell.id, null, 5, 0)
  assert.deepEqual(history.rows.slice(0, 3).map((r) => [r.quantity, r.note]),
    [[2, `Cancelled order ${order.orderNumber}`], [10, 'Bought a crate'], [-2, `Order ${order.orderNumber}`]])

  // Paid, then completed, then removed by mistake: the 1 it took goes back, once.
  const second = await anon('create_order', 'Neha', '9811111111', items([hell.id, 1]))
  await anon('submit_payment', second.order.orderNumber, '9811111111', 'Neha S')
  const id2 = (await owner('admin_orders', 'new', null, null, 'Neha', 1)).orders[0].id
  await owner('admin_set_status', id2, 'COMPLETED')
  assert.equal((await product('Hell')).stock, 14)
  assert.deepEqual(await owner('admin_remove_order', id2, ''), { itemsBack: 1 })
  assert.equal((await product('Hell')).stock, 15)
  // Put back to 5 so later tests see the seeded count.
  await owner('admin_adjust_stock', JSON.stringify([{ productId: hell.id, type: 'ADJUSTMENT', set: 5 }]), null)
})

test('owner records an offline sale: counted in sales at once, taken out of stock', async () => {
  const before = (await owner('admin_analytics', null, null)).today.revenue
  const lays = await product('Green Lays') // 9 in stock
  await rejects(owner('admin_record_sale', '', '', '[]'), /at least one item/)
  await rejects(owner('admin_record_sale', '', '', JSON.stringify([{ productId: lays.id, quantity: 10 }])), /Only 9 × Green Lays in stock/)
  await rejects(owner('admin_record_sale', '', '12345', JSON.stringify([{ productId: lays.id, quantity: 1 }])), /10-digit/)
  await rejects(anon('admin_record_sale', '', '', JSON.stringify([{ productId: lays.id, quantity: 1 }])), /permission denied|not allowed/i)
  const sale = await owner('admin_record_sale', '', '+91 98765 11111', JSON.stringify([{ productId: lays.id, quantity: 2 }]))
  assert.equal(sale.customerName, 'Walk-in')
  assert.equal(sale.customerPhone, '9876511111')
  assert.equal(sale.source, 'OFFLINE')
  assert.equal(sale.orderStatus, 'COMPLETED')
  assert.equal(sale.totalAmount, lays.price * 2)
  assert.equal((await owner('admin_analytics', null, null)).today.revenue, before + lays.price * 2)
  assert.equal((await product('Green Lays')).stock, lays.stock - 2)
  const history = await owner('admin_stock_history', lays.id, null, 5, 0)
  assert.deepEqual([history.rows[0].quantity, history.rows[0].note], [-2, `Offline sale ${sale.orderNumber}`])
})

test('cost prices: owner only, custom offline prices, profit in analytics', async () => {
  const munch = await product('Green Lays') // 7 left after the sale above
  const save = (extra) => owner('admin_save_product', munch.id, { name: munch.name, price: munch.price, categoryId: munch.categoryId, isActive: true, ...extra })
  await rejects(save({ cost: 'abc' }), /Cost price must be a number/)
  await rejects(save({ cost: 25.555 }), /Cost price must be a number/)
  await save({ cost: 6.5 })
  assert.equal((await owner('admin_products')).find((p) => p.id === munch.id).cost, 6.5)
  await save({}) // no cost key: cost kept
  assert.equal((await owner('admin_products')).find((p) => p.id === munch.id).cost, 6.5)
  await rejects(as('anon', 'select * from "ProductCost"'), /permission denied/)
  await rejects(as('authenticated', 'select * from "ProductCost"', [], STRANGER), /permission denied/)
  assert.equal('cost' in (await as('anon', 'select * from "Product" limit 1'))[0], false)

  const before = (await owner('admin_analytics', null, null)).range
  await rejects(owner('admin_record_sale', '', '', JSON.stringify([{ productId: munch.id, quantity: 1 }, { productId: munch.id, quantity: 2 }])), /cannot be recorded/)
  await rejects(owner('admin_record_sale', '', '', JSON.stringify([{ productId: munch.id, quantity: 1, price: 2.5 }])), /whole rupees/)
  await rejects(owner('admin_record_sale', '', '', JSON.stringify([{ productId: munch.id, quantity: 1, price: -1 }])), /whole rupees/)
  const sale = await owner('admin_record_sale', 'Friend', '', JSON.stringify([{ productId: munch.id, quantity: 3, price: 8 }]))
  assert.equal(sale.totalAmount, 24)
  assert.equal(sale.items[0].unitPriceSnapshot, 8)
  assert.equal(Number(sale.items[0].unitCostSnapshot), 6.5)
  const after = (await owner('admin_analytics', null, null)).range
  assert.equal(after.revenue, before.revenue + 24)
  assert.equal(after.profit, Math.round(before.profit + 24 - 3 * 6.5))
  assert.equal(after.noCostRevenue, before.noCostRevenue)
  assert.equal((await owner('admin_analytics', null, null)).bestSellers.find((b) => b.name === 'Green Lays').profit !== null, true)

  await save({ cost: '' }) // empty: cost removed
  assert.equal((await owner('admin_products')).find((p) => p.id === munch.id).cost, null)
})

test('money spent on stock: inventory cost is negative, net profit = sales + inventory cost', async () => {
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  await rejects(anon('admin_add_purchase', 100, '', null), /permission denied/)
  await rejects(as('anon', 'select * from "InventoryPurchase"'), /permission denied/)
  await rejects(owner('admin_add_purchase', 0, '', null), /amount you spent/)
  await rejects(owner('admin_add_purchase', 10.555, '', null), /2 digits/)
  await rejects(owner('admin_add_purchase', 10, '', '2999-01-01'), /future/)
  const before = await owner('admin_analytics', null, null)
  await owner('admin_add_purchase', 1500.5, 'Chips box from D-Mart', null)
  await owner('admin_add_purchase', 200, '', today)
  const after = await owner('admin_analytics', null, null)
  assert.equal(after.range.inventoryCost, before.range.inventoryCost - 1700.5)
  assert.equal(after.range.netProfit, after.range.revenue + after.range.inventoryCost)
  assert.equal(after.purchases.length, before.purchases.length + 2)
  assert.equal(after.itemsInStock, Number((await db.query('select sum(stock) n from "Product"')).rows[0].n))
  const old = await owner('admin_analytics', '2020-01-01', '2020-01-31')
  assert.equal(old.range.inventoryCost, 0) // outside the chosen dates
  await owner('admin_delete_purchase', after.purchases.find((x) => x.note === 'Chips box from D-Mart').id)
  assert.equal((await owner('admin_analytics', null, null)).range.inventoryCost, before.range.inventoryCost - 200)
  await rejects(owner('admin_delete_purchase', 'nope'), /already removed/)
})

test('owner removes a completed order recorded by mistake: out of sales, items back in stock', async () => {
  const kurkure = await product('Kurkure') // 4 in stock, no other test touches it
  const sale = await owner('admin_record_sale', '', '', JSON.stringify([{ productId: kurkure.id, quantity: 3 }]))
  assert.equal((await product('Kurkure')).stock, 1)
  const before = await owner('admin_analytics', null, null)
  await rejects(anon('admin_remove_order', sale.id, ''), /permission denied/)
  assert.deepEqual(await owner('admin_remove_order', sale.id, ''), { itemsBack: 3 })
  assert.equal((await product('Kurkure')).stock, 4)
  const after = await owner('admin_analytics', null, null)
  assert.equal(after.range.revenue, before.range.revenue - sale.totalAmount)
  assert.equal(after.today.revenue, before.today.revenue - sale.totalAmount)
  const removed = await owner('admin_order', sale.id)
  assert.deepEqual([removed.orderStatus, removed.cancelReason], ['CANCELLED', 'Removed: recorded by mistake'])
  await rejects(owner('admin_remove_order', sale.id, ''), /Only completed orders/) // not twice
  const history = await owner('admin_stock_history', kurkure.id, null, 5, 0)
  assert.deepEqual([history.rows[0].quantity, history.rows[0].note], [3, `Removed order ${sale.orderNumber}`])

  // Website orders (and offline sales from before they took stock out) also put their items back.
  const done = (await owner('admin_orders', 'completed', null, null, null, 1)).orders.find((o) => o.source === 'ONLINE')
  const units = done.items.reduce((n, i) => n + i.quantity, 0)
  const stockBefore = Number((await db.query('select sum(stock) n from "Product"')).rows[0].n)
  assert.deepEqual(await owner('admin_remove_order', done.id, 'Test order'), { itemsBack: units })
  assert.equal(Number((await db.query('select sum(stock) n from "Product"')).rows[0].n), stockBefore + units)
  await rejects(owner('admin_remove_order', (await owner('admin_orders', 'unpaid', null, null, null, 1)).orders[0].id, ''), /Only completed orders/)
})

test('stock is changed only by the owner, with history and stale-edit protection', async () => {
  const munch = await product('Munch') // 4
  await owner('admin_adjust_stock', JSON.stringify([{ productId: munch.id, type: 'RESTOCK', delta: 6 }]), '−1 damaged packet (₹10)')
  assert.equal((await product('Munch')).stock, 10)
  await rejects(owner('admin_adjust_stock', JSON.stringify([{ productId: munch.id, type: 'ADJUSTMENT', delta: -11 }]), null), /below 0/)
  await rejects(owner('admin_adjust_stock', JSON.stringify([{ productId: munch.id, type: 'ADJUSTMENT', set: 3, expected: 4 }]), null), /changed to 10 somewhere else/)
  await rejects(owner('admin_adjust_stock', JSON.stringify([{ productId: munch.id, type: 'ADJUSTMENT', set: 3, delta: 1 }]), null), /either/)
  await owner('admin_adjust_stock', JSON.stringify([{ productId: munch.id, type: 'ADJUSTMENT', set: 3, expected: 10 }]), 'Stock count')
  const history = await owner('admin_stock_history', munch.id, null, 50, 0)
  assert.deepEqual(history.rows.map((r) => [r.previousStock, r.newStock, r.note]), [[10, 3, 'Stock count'], [4, 10, '−1 damaged packet (₹10)'], [0, 4, 'Opening stock (from Notion)']])
  assert.equal(history.rows[0].product.name, 'Munch')
})

test('products and categories: create, edit, protected delete', async () => {
  await rejects(owner('admin_save_category', null, 'Chips', 9), /already a category/)
  await owner('admin_save_category', null, 'Sweets', 6)
  const sweets = (await owner('admin_categories')).find((c) => c.name === 'Sweets')
  assert.equal(sweets._count.products, 0)
  await rejects(owner('admin_save_product', null, { name: 'Ladoo', price: 0, categoryId: sweets.id }), /Price must be between/)
  await rejects(owner('admin_save_product', null, { name: 'Ladoo', price: 15, categoryId: sweets.id, imageUrl: 'http://x' }), /https/)
  const ladoo = await owner('admin_save_product', null, { name: 'Ladoo', price: 15, mrp: 12, categoryId: sweets.id, stock: 5, isActive: true, isFeatured: false })
  assert.equal(ladoo.stock, 5)
  const edited = await owner('admin_save_product', ladoo.id, { name: 'Besan Ladoo', price: 18, categoryId: sweets.id, stock: 8, expectedStock: 5, isActive: true, isFeatured: true })
  assert.equal(edited.price, 18)
  assert.equal(edited.stock, 8)
  await rejects(owner('admin_save_product', ladoo.id, { name: 'Besan Ladoo', price: 18, categoryId: sweets.id, stock: 1, expectedStock: 5 }), /somewhere else/)
  await rejects(owner('admin_delete_category', sweets.id), /still has 1 product/)
  await rejects(owner('admin_delete_product', (await product('Maggi')).id), /past orders/)
  await owner('admin_delete_product', ladoo.id)
  await owner('admin_delete_category', sweets.id)
  const listed = await owner('admin_products')
  assert.equal(listed.length, 24)
  assert.equal(listed.find((p) => p.name === 'Maggi')._count.orderItems > 0, true)

  await owner('admin_save_product', (await product('Hell')).id, { name: 'Hell', price: 90, categoryId: (await product('Hell')).categoryId, isActive: false })
  assert.equal((await anon('get_store')).products.some((p) => p.name === 'Hell'), false)
  assert.equal((await as('anon', `select count(*)::int n from "Product"`))[0].n, 23) // hidden products are hidden from direct reads too
})

test('one phone can place as many unpaid orders as it likes', async () => {
  const maggi = await product('Maggi')
  for (let i = 0; i < 5; i++) await anon('create_order', 'Many', '9000000001', items([maggi.id, 1]))
})

test('WhatsApp alert goes to the owner when a customer presses I have paid', async () => {
  const settings = await owner('admin_settings')
  await rejects(owner('admin_test_alert'), /Turn on phone notifications/)
  await rejects(anon('send_whatsapp', 'hi'), /permission denied/)
  await rejects(owner('admin_save_settings', JSON.stringify({ ...settings, alertPhone: '12345' })), /country code/)
  let saved = await owner('admin_save_settings', JSON.stringify({ ...settings, alertPhone: '98765 43210', alertKey: 'abc123' }))
  assert.equal(saved.alertPhone, '+919876543210')
  assert.equal(saved.alertKeySet, true)
  assert.equal(saved.alertKey, undefined) // the key never goes back to the browser
  saved = await owner('admin_save_settings', JSON.stringify({ ...saved, alertKey: '' })) // blank keeps the saved key
  assert.equal(saved.alertKeySet, true)

  await owner('admin_test_alert')
  const maggi = await product('Maggi')
  const { order } = await anon('create_order', 'Zoya', '9811111111', items([maggi.id, 2]))
  assert.equal((await db.query('select count(*)::int n from net.calls')).rows[0].n, 1) // the test message; placing an order alone sends nothing
  await anon('submit_payment', order.orderNumber, '9811111111', 'Zoya Khan')
  const calls = (await db.query('select url, params from net.calls')).rows
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, 'https://api.callmebot.com/whatsapp.php')
  assert.equal(calls[1].params.phone, '+919876543210')
  assert.equal(calls[1].params.apikey, 'abc123')
  assert.equal(calls[1].params.text, `*New paid order ${order.orderNumber} – ₹40*
Name: Zoya (9811111111)
Paid as: Zoya Khan
Items: 2× Maggi`)
})

test('phone notifications through ntfy: a secret topic, sent when a customer presses I have paid', async () => {
  await db.query('delete from net.calls')
  await rejects(anon('admin_set_push', true), /permission denied/)
  await rejects(anon('send_push', 'a', 'b'), /permission denied/)
  const on = await owner('admin_set_push', true)
  assert.match(on.pushTopic, /^hostel-snacks-[0-9a-f]{32}$/)
  assert.notEqual((await owner('admin_set_push', true)).pushTopic, on.pushTopic) // a fresh secret each time
  const topic = (await owner('admin_settings')).pushTopic
  const { order } = await anon('create_order', 'Kabir', '9822222222', items([(await product('Maggi')).id, 1]))
  await anon('submit_payment', order.orderNumber, '9822222222', 'Kabir S')
  const push = (await db.query(`select params from net.calls where url = 'https://ntfy.sh/'`)).rows
  assert.equal(push.length, 1)
  assert.equal(push[0].params.topic, topic)
  assert.equal(push[0].params.title, `New paid order ${order.orderNumber} – ₹20`)
  assert.match(push[0].params.message, /Kabir/)
  assert.equal((await owner('admin_set_push', false)).pushTopic, '')
})
