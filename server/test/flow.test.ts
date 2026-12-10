// End-to-end tests against a real PostgreSQL: ordering, UPI payment confirmation, stock, auth.
// Run: npm test   (TEST_DATABASE_URL = any Postgres server you can create databases on; otherwise a throwaway one starts from devdb/)
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { io as connectSocket, type Socket } from 'socket.io-client'

// Each run creates its own temporary database on the server and drops it afterwards; existing databases are never touched.
let stopServer = async () => {}
let serverUrl = process.env.TEST_DATABASE_URL
if (!serverUrl) {
  // @ts-ignore plain JS helper; install it first with: npm install --prefix devdb
  const { startPostgres } = await import('../../devdb/pg.mjs')
  const db = await startPostgres({ dir: fileURLToPath(new URL('../../devdb/test-data', import.meta.url)), port: 5434, database: 'postgres', persistent: false })
  serverUrl = db.url as string
  stopServer = () => db.pg.stop()
}
const testDb = `snacks_test_${Date.now()}`
const sql = async (query: string) => {
  const client = new pg.Client({ connectionString: serverUrl })
  await client.connect()
  try { await client.query(query) } finally { await client.end() }
}
await sql(`CREATE DATABASE "${testDb}" ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C' LC_CTYPE 'C'`) // UTF-8 like production, whatever the server default
const dbUrl = new URL(serverUrl)
dbUrl.pathname = `/${testDb}`
Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: dbUrl.toString(), JWT_SECRET: 'x'.repeat(40), CLOUDINARY_URL: '',
})
execSync('npx prisma migrate deploy', { env: process.env, stdio: 'ignore' })

const { createApp } = await import('../src/app.js')
const { prisma } = await import('../src/db.js')
const { initRealtime } = await import('../src/realtime.js')
const bcrypt = (await import('bcryptjs')).default

let server: Server
let base = ''
let adminCookie = ''
let adminSocket: Socket
const newOrderEvents: string[] = []
let categoryId = ''

async function api(method: string, path: string, body?: unknown, cookie = '') {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: await res.json(), headers: res.headers }
}
const admin = (method: string, path: string, body?: unknown) => api(method, '/api/admin' + path, body, adminCookie)

async function product(name: string, stock: number, price = 20) {
  return prisma.product.create({ data: { name, price, mrp: price, stock, categoryId } })
}
const stockOf = async (id: string) => prisma.product.findUniqueOrThrow({ where: { id }, select: { stock: true } })

async function checkout(items: { productId: string; quantity: number }[], phone = '9876543210') {
  return api('POST', '/api/checkout', { name: 'Test Student', phone, items })
}
let refCounter = 0
const newRef = () => String(400000000000 + ++refCounter) // a fresh 12-digit UPI reference
async function sendRef(orderNumber: string, upiRef = newRef(), phone = '9876543210') {
  return api('POST', '/api/orders/payment', { orderNumber, phone, upiRef })
}
const orderId = async (orderNumber: string) => (await prisma.order.findUniqueOrThrow({ where: { orderNumber } })).id
async function until(check: () => boolean | Promise<boolean>, ms = 3000) {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 25))
  }
}

before(async () => {
  server = createServer(createApp())
  initRealtime(server, [])
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://localhost:${(server.address() as AddressInfo).port}`
  categoryId = (await prisma.category.create({ data: { name: 'Test' } })).id
  await prisma.admin.create({ data: { username: 'owner', passwordHash: await bcrypt.hash('correct-horse', 10) } })
  await prisma.storeSettings.create({ data: { id: 1, isOpen: false, roomNumber: '' } })
})

after(async () => {
  adminSocket?.close()
  await new Promise((r) => server.close(r))
  await prisma.$disconnect()
  await sql(`DROP DATABASE "${testDb}" WITH (FORCE)`)
  await stopServer()
})

test('admin APIs require login; login, session and CSRF header work', async () => {
  for (const [method, path] of [['GET', '/products'], ['GET', '/dashboard'], ['GET', '/orders'], ['GET', '/settings'], ['POST', '/inventory'], ['POST', '/orders/x/confirm-payment']])
    assert.equal((await api(method, '/api/admin' + path, method === 'POST' ? {} : undefined)).status, 401, `${method} ${path} needs login`)
  assert.equal((await api('POST', '/api/admin/login', { username: 'owner', password: 'wrong' })).status, 401)
  assert.equal((await api('POST', '/api/admin/login', { username: 'nobody', password: 'wrong' })).status, 401)
  const login = await api('POST', '/api/admin/login', { username: 'owner', password: 'correct-horse' })
  assert.equal(login.status, 200)
  const setCookie = login.headers.get('set-cookie') ?? ''
  assert.match(setCookie, /HttpOnly/i)
  adminCookie = setCookie.split(';')[0]
  assert.equal((await admin('GET', '/me')).body.username, 'owner')
  assert.equal((await api('GET', '/api/admin/me', undefined, 'admin_token=forged.token.value')).status, 401)
  const noHeader = await fetch(base + '/api/admin/settings/open', { method: 'POST', headers: { 'content-type': 'application/json', cookie: adminCookie }, body: '{"isOpen":false}' })
  assert.equal(noHeader.status, 403)

  adminSocket = connectSocket(base, { transports: ['websocket'], extraHeaders: { cookie: adminCookie } })
  adminSocket.on('order:new', (o: { orderNumber: string }) => newOrderEvents.push(o.orderNumber))
  await until(() => adminSocket.connected)
})

test('closed store, missing room number or UPI ID block checkout; browsing still works', async () => {
  const p = await product('Closed Chips', 5)
  assert.equal((await checkout([{ productId: p.id, quantity: 1 }])).status, 409)
  assert.equal((await admin('POST', '/settings/open', { isOpen: true })).status, 400, 'cannot open without a room number')
  const settings = { storeName: 'Night Owl', logoUrl: '', hostelName: 'Block B', roomNumber: '214', pickupInstructions: 'Knock twice', contactNumber: '9000000000', isOpen: true, lowStockThreshold: 5, minOrderValue: 0, upiId: '', upiName: 'Night Owl' }
  assert.equal((await admin('PUT', '/settings', settings)).status, 400, 'cannot open without a UPI ID')
  assert.equal((await admin('PUT', '/settings', { ...settings, upiId: 'not a upi id' })).status, 400)
  assert.equal((await admin('PUT', '/settings', { ...settings, upiId: 'nightowl@okaxis' })).status, 200)
  const store = await api('GET', '/api/store')
  assert.equal(store.body.store.isOpen, true)
  assert.equal(store.body.store.roomNumber, undefined, 'room number is only shown after ordering')
})

test('checkout validates input and stock on the server', async () => {
  const p = await product('Validated Kurkure', 2)
  const inactive = await prisma.product.create({ data: { name: 'Hidden', price: 10, stock: 5, categoryId, isActive: false } })
  assert.equal((await api('POST', '/api/checkout', { name: 'A', phone: '123', items: [] })).status, 400)
  assert.match((await checkout([{ productId: p.id, quantity: 1 }], '12345')).body.error, /mobile number/)
  assert.match((await checkout([{ productId: p.id, quantity: 3 }])).body.error, /Only 2/)
  assert.equal((await checkout([{ productId: inactive.id, quantity: 1 }])).status, 409)
  assert.equal((await checkout([{ productId: 'nope', quantity: 1 }])).status, 409)
  assert.equal((await checkout([{ productId: p.id, quantity: -1 }])).status, 400)
})

test('UPI flow: order, customer sends reference, owner confirms; stock is never touched by orders', async () => {
  const p = await product('Paid Maggi', 5, 20)
  const placed = await checkout([{ productId: p.id, quantity: 2 }])
  assert.equal(placed.status, 201)
  const { orderNumber } = placed.body.order
  assert.equal(placed.body.order.totalAmount, 40, 'total comes from database prices')
  assert.equal(placed.body.order.orderStatus, 'PENDING_PAYMENT')
  assert.deepEqual(placed.body.order.payTo, { upiId: 'nightowl@okaxis', upiName: 'Night Owl' })
  assert.equal(placed.body.order.pickup, null, 'no pickup room before payment is confirmed')
  assert.equal(newOrderEvents.includes(orderNumber), false, 'owner is not alerted before the customer says they paid')

  assert.equal((await sendRef(orderNumber, '12345')).status, 400, 'reference must be 12 digits')
  assert.equal((await sendRef(orderNumber, newRef(), '9000000009')).status, 404, 'only the customer who ordered can submit')
  const ref = newRef()
  const sent = await sendRef(orderNumber, ref.slice(0, 4) + ' ' + ref.slice(4))
  assert.equal(sent.status, 200)
  assert.equal(sent.body.upiRef, ref, 'spaces are ignored')
  await until(() => newOrderEvents.includes(orderNumber))
  assert.equal((await sendRef(orderNumber)).status, 200, 'a mistyped reference can be corrected before confirmation')
  const corrected = (await prisma.order.findUniqueOrThrow({ where: { orderNumber } })).upiRef!

  const other = await checkout([{ productId: p.id, quantity: 1 }])
  assert.match((await sendRef(other.body.order.orderNumber, corrected)).body.error, /already used/, 'one UPI payment cannot pay for two orders')

  const id = await orderId(orderNumber)
  const confirmed = await admin('POST', `/orders/${id}/confirm-payment`)
  assert.equal(confirmed.body.orderStatus, 'PLACED')
  assert.ok(confirmed.body.paidAt)
  assert.equal((await admin('POST', `/orders/${id}/confirm-payment`)).status, 409, 'confirming twice changes nothing')
  assert.equal((await sendRef(orderNumber)).status, 409, 'reference is locked once confirmed')
  const tracked = await api('POST', '/api/orders/track', { orderNumber, phone: '9876543210' })
  assert.equal(tracked.body.pickup.roomNumber, '214')
  assert.equal(tracked.body.payTo, null)

  assert.equal((await stockOf(p.id)).stock, 5, 'orders never change stock; the owner does')
  assert.equal(await prisma.inventoryTransaction.count({ where: { productId: p.id } }), 0)
  assert.equal(newOrderEvents.filter((n) => n === orderNumber).length, 1, 'owner alerted exactly once')
})

test('owner cannot confirm without a reference; cancelling works for unpaid and paid orders only once', async () => {
  const p = await product('Cancel Kurkure', 5, 30)
  const unpaid = (await checkout([{ productId: p.id, quantity: 1 }])).body.order.orderNumber
  const unpaidId = await orderId(unpaid)
  assert.equal((await admin('POST', `/orders/${unpaidId}/confirm-payment`)).status, 409)
  assert.equal((await admin('POST', `/orders/${unpaidId}/cancel`, { reason: 'Payment not received' })).body.orderStatus, 'CANCELLED')
  assert.equal((await sendRef(unpaid)).status, 409, 'cancelled orders cannot be paid')

  const paid = (await checkout([{ productId: p.id, quantity: 1 }])).body.order.orderNumber
  await sendRef(paid)
  const paidId = await orderId(paid)
  await admin('POST', `/orders/${paidId}/confirm-payment`)
  const cancelled = await admin('POST', `/orders/${paidId}/cancel`, { reason: 'Ran out' })
  assert.equal(cancelled.body.cancelReason, 'Ran out')
  assert.equal((await admin('POST', `/orders/${paidId}/cancel`, { reason: 'again' })).status, 409)
  assert.equal((await api('POST', '/api/orders/track', { orderNumber: paid, phone: '9876543210' })).body.pickup, null, 'no pickup for cancelled orders')
  assert.equal((await stockOf(p.id)).stock, 5)
})

test('admin order filters separate payments to check from unpaid orders', async () => {
  const counts = (await admin('GET', '/orders?status=all')).body.counts
  const confirm = await prisma.order.count({ where: { orderStatus: 'PENDING_PAYMENT', upiRef: { not: null } } })
  const unpaid = await prisma.order.count({ where: { orderStatus: 'PENDING_PAYMENT', upiRef: null } })
  assert.equal(counts.confirm, confirm)
  assert.equal(counts.unpaid, unpaid)
  assert.equal(counts.all, (await prisma.order.count()) - unpaid)
  const ref = (await prisma.order.findFirstOrThrow({ where: { upiRef: { not: null } } })).upiRef!
  const found = (await admin('GET', `/orders?status=all&q=${ref}`)).body.orders
  assert.equal(found.length, 1, 'search by UPI reference')
  assert.equal((await admin('GET', '/dashboard')).body.toConfirm, confirm)
})

test('order status moves forward only; the customer can track and gets live updates', async () => {
  const p = await product('Tedhe Medhe Test', 5, 25)
  const { body } = await checkout([{ productId: p.id, quantity: 1 }], '9123456780')
  const unpaid = await api('POST', '/api/orders/track', { orderNumber: body.order.orderNumber, phone: '9123456780' })
  assert.equal(unpaid.body.pickup, null, 'no pickup details before payment')
  await sendRef(body.order.orderNumber, newRef(), '9123456780')
  const id = await orderId(body.order.orderNumber)
  assert.equal((await admin('POST', `/orders/${id}/status`, { status: 'PREPARING' })).status, 409, 'cannot prepare before payment is confirmed')
  await admin('POST', `/orders/${id}/confirm-payment`)

  assert.equal((await api('POST', '/api/orders/track', { orderNumber: body.order.orderNumber, phone: '9999999999' })).status, 404)
  const tracked = await api('POST', '/api/orders/track', { orderNumber: body.order.orderNumber.toLowerCase(), phone: '09123456780' })
  assert.equal(tracked.status, 200)
  assert.equal(tracked.body.pickup.roomNumber, '214')
  assert.equal(tracked.body.customerPhone, undefined)

  const customer = connectSocket(base, { transports: ['websocket'] })
  const statuses: string[] = []
  customer.on('order:status', (o: { orderStatus: string }) => statuses.push(o.orderStatus))
  assert.equal(await customer.emitWithAck('order:watch', { orderNumber: body.order.orderNumber, phone: '9000000001' }), false)
  assert.equal(await customer.emitWithAck('order:watch', { orderNumber: body.order.orderNumber, phone: '9123456780' }), true)

  for (const status of ['PREPARING', 'READY', 'COMPLETED']) assert.equal((await admin('POST', `/orders/${id}/status`, { status })).body.orderStatus, status)
  assert.equal((await admin('POST', `/orders/${id}/status`, { status: 'PREPARING' })).status, 409)
  assert.equal((await admin('POST', `/orders/${id}/cancel`, { reason: 'too late' })).status, 409)
  await until(() => statuses.length === 3)
  assert.deepEqual(statuses, ['PREPARING', 'READY', 'COMPLETED'])
  customer.close()
})

test('inventory: restock, stale edits refused, never negative, history recorded', async () => {
  const p = await product('Inventory Maggi Masala', 4)
  assert.equal((await admin('POST', '/inventory', { changes: [{ productId: p.id, type: 'RESTOCK', delta: 6 }], note: 'Bought from wholesaler' })).status, 200)
  assert.equal((await stockOf(p.id)).stock, 10)
  assert.equal((await admin('POST', '/inventory', { changes: [{ productId: p.id, type: 'ADJUSTMENT', set: 3, expected: 4 }] })).status, 409)
  assert.equal((await admin('POST', '/inventory', { changes: [{ productId: p.id, type: 'ADJUSTMENT', delta: -11 }] })).status, 409)
  assert.equal((await admin('POST', '/inventory', { changes: [{ productId: p.id, type: 'ADJUSTMENT', set: 9, expected: 10 }], note: '−1 damaged packet (₹10)' })).status, 200)
  const history = (await admin('GET', `/inventory/transactions?productId=${p.id}`)).body.rows
  assert.deepEqual(history.map((h: { transactionType: string; quantity: number }) => [h.transactionType, h.quantity]), [['ADJUSTMENT', -1], ['RESTOCK', 6]])
  await assert.rejects(prisma.$executeRaw`UPDATE "Product" SET stock = -1 WHERE id = ${p.id}`, 'database refuses negative stock')
})

test('products with orders cannot be deleted; dashboard and analytics add up', async () => {
  const sold = await prisma.orderItem.findFirstOrThrow()
  assert.equal((await admin('DELETE', `/products/${sold.productId}`)).status, 409)
  const unused = await product('Never Sold', 1)
  assert.equal((await admin('DELETE', `/products/${unused.id}`)).status, 200)

  const paidOrders = await prisma.order.findMany({ where: { orderStatus: { in: ['PLACED', 'PREPARING', 'READY', 'COMPLETED'] } } })
  assert.ok(paidOrders.length >= 2)
  const revenue = paidOrders.reduce((s, o) => s + o.totalAmount, 0)
  const dash = (await admin('GET', '/dashboard')).body
  assert.equal(dash.revenueToday, revenue)
  assert.equal(dash.ordersToday, paidOrders.length)
  const stats = (await admin('GET', '/analytics')).body
  assert.equal(stats.today.revenue, revenue)
  assert.equal(stats.range.revenue, revenue)
  assert.equal(stats.daily.at(-1).revenue, revenue)
  assert.equal(stats.bestSellers.reduce((s: number, b: { revenue: number }) => s + b.revenue, 0), revenue)
})

test('repeated failed logins are rate limited', async () => {
  const statuses = []
  for (let i = 0; i < 12; i++) statuses.push((await api('POST', '/api/admin/login', { username: 'owner', password: 'guess' + i })).status)
  assert.ok(statuses.includes(429), statuses.join(','))
})
