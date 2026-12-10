import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { v2 as cloudinary } from 'cloudinary'
import { z } from 'zod'
import { clearSessionCookie, requireAdmin, setSessionCookie, signToken } from '../auth.js'
import { prisma, getSettings, HttpError, istDateKey, istDateToUtc, istDayStart } from '../db.js'
import { env } from '../env.js'
import type { OrderStatus, Prisma } from '../generated/prisma/client.js'
import { adjustStock, isLowStock, thresholdOf } from '../inventory.js'
import { cancelOrder, confirmPayment, setOrderStatus } from '../orders.js'
import { emitCatalogChanged } from '../realtime.js'
import { productSchema, settingsSchema } from '../validation.js'
import { limiter } from './public.js'

export const adminRouter = Router()
const DAY = 86_400_000
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date')
const id = (raw: unknown) => z.string().min(1).max(40).parse(raw)

// ---------- Auth ----------
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser', 10) // so unknown usernames take as long as wrong passwords

adminRouter.post('/login', limiter(15, 10, 'Too many failed login attempts. Try again in 15 minutes.', true), async (req, res) => {
  const { username, password } = z.object({ username: z.string().trim().min(1).max(50), password: z.string().min(1).max(200) }).parse(req.body)
  const admin = await prisma.admin.findUnique({ where: { username } })
  const ok = await bcrypt.compare(password, admin?.passwordHash ?? DUMMY_HASH)
  if (!admin || !ok) throw new HttpError(401, 'Wrong username or password.')
  setSessionCookie(res, signToken(admin.id))
  res.json({ username: admin.username })
})

adminRouter.post('/logout', (_req, res) => {
  clearSessionCookie(res)
  res.json({ ok: true })
})

adminRouter.use(requireAdmin)

adminRouter.get('/me', async (_req, res) => {
  const admin = await prisma.admin.findUnique({ where: { id: res.locals.adminId } })
  if (!admin) throw new HttpError(401, 'Please log in again.')
  res.json({ username: admin.username })
})

// ---------- Home (stock portal header) ----------
// Sales = orders whose payment the owner confirmed and that were not cancelled.
const paid = { orderStatus: { in: ['PLACED', 'PREPARING', 'READY', 'COMPLETED'] as OrderStatus[] } }

function dailySeries(orders: { paidAt: Date | null; totalAmount: number }[], fromKey: string, days: number) {
  const series = Array.from({ length: days }, (_, i) => ({ date: istDateKey(new Date(istDateToUtc(fromKey).getTime() + i * DAY)), revenue: 0, orders: 0 }))
  const byDate = new Map(series.map((d) => [d.date, d]))
  for (const o of orders) {
    const day = o.paidAt && byDate.get(istDateKey(o.paidAt))
    if (day) { day.revenue += o.totalAmount; day.orders++ }
  }
  return series
}

adminRouter.get('/dashboard', async (_req, res) => {
  const today = istDayStart()
  const [s, todayAgg, active, toConfirm, inStock] = await Promise.all([
    getSettings(),
    prisma.order.aggregate({ where: { ...paid, paidAt: { gte: today } }, _sum: { totalAmount: true }, _count: true }),
    prisma.order.groupBy({ by: ['orderStatus'], where: { orderStatus: { in: ['PLACED', 'PREPARING', 'READY'] } }, _count: true }),
    prisma.order.count({ where: ORDER_FILTERS.confirm }),
    prisma.product.count({ where: { stock: { gt: 0 } } }),
  ])
  const count = (st: OrderStatus) => active.find((a) => a.orderStatus === st)?._count ?? 0
  res.json({
    isOpen: s.isOpen,
    ordersToday: todayAgg._count,
    revenueToday: todayAgg._sum.totalAmount ?? 0,
    toConfirm,
    toPack: count('PLACED') + count('PREPARING'),
    ready: count('READY'),
    setup: { roomNumber: !!s.roomNumber, upiId: !!s.upiId, stockEntered: inStock > 0, imageUploads: !!env.CLOUDINARY_URL },
  })
})

// ---------- Categories ----------
const categorySchema = z.object({ name: z.string().trim().min(1, 'Name is required').max(40), sortOrder: z.number().int().min(0).max(1000).default(0) })

adminRouter.get('/categories', async (_req, res) => {
  res.json(await prisma.category.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { _count: { select: { products: true } } } }))
})
adminRouter.post('/categories', async (req, res) => {
  const category = await prisma.category.create({ data: categorySchema.parse(req.body) })
  emitCatalogChanged()
  res.status(201).json(category)
})
adminRouter.put('/categories/:id', async (req, res) => {
  const category = await prisma.category.update({ where: { id: id(req.params.id) }, data: categorySchema.parse(req.body) })
  emitCatalogChanged()
  res.json(category)
})
adminRouter.delete('/categories/:id', async (req, res) => {
  const products = await prisma.product.count({ where: { categoryId: id(req.params.id) } })
  if (products) throw new HttpError(409, `This category still has ${products} product(s). Move or delete them first.`)
  await prisma.category.delete({ where: { id: id(req.params.id) } })
  emitCatalogChanged()
  res.json({ ok: true })
})

// ---------- Products ----------
async function assertCategory(categoryId: string) {
  if (!(await prisma.category.findUnique({ where: { id: categoryId } }))) throw new HttpError(400, 'Choose a valid category.')
}
const stockCount = z.number().int().min(0, 'Stock cannot be negative').max(100000)

adminRouter.get('/products', async (_req, res) => {
  const [s, products] = await Promise.all([
    getSettings(),
    prisma.product.findMany({ orderBy: [{ category: { sortOrder: 'asc' } }, { name: 'asc' }], include: { category: { select: { name: true } }, _count: { select: { orderItems: true } } } }),
  ])
  res.json(products.map((p) => ({ ...p, threshold: thresholdOf(p, s), lowStock: isLowStock(p, s) })))
})

adminRouter.post('/products', async (req, res) => {
  const data = productSchema.parse(req.body)
  const openingStock = stockCount.default(0).parse(req.body?.stock ?? 0)
  await assertCategory(data.categoryId)
  const product = await prisma.product.create({ data })
  if (openingStock) await adjustStock([{ productId: product.id, type: 'ADJUSTMENT', set: openingStock }], 'Opening stock')
  emitCatalogChanged()
  res.status(201).json(product)
})

adminRouter.put('/products/:id', async (req, res) => {
  const productId = id(req.params.id)
  const data = productSchema.parse(req.body)
  // Optional stock edit from the product form; expectedStock stops it from overwriting a change made elsewhere meanwhile.
  const stockEdit = z.object({ stock: stockCount, expectedStock: z.number().int() }).partial().parse(req.body)
  await assertCategory(data.categoryId)
  await prisma.product.update({ where: { id: productId }, data })
  if (stockEdit.stock !== undefined && stockEdit.expectedStock !== undefined && stockEdit.stock !== stockEdit.expectedStock)
    await adjustStock([{ productId, type: 'ADJUSTMENT', set: stockEdit.stock, expected: stockEdit.expectedStock }], 'Edited in product form')
  emitCatalogChanged()
  res.json(await prisma.product.findUnique({ where: { id: productId } }))
})

adminRouter.delete('/products/:id', async (req, res) => {
  const productId = id(req.params.id)
  if (await prisma.orderItem.count({ where: { productId } }))
    throw new HttpError(409, 'This product has past orders, so it cannot be deleted. Mark it inactive instead to hide it from customers.')
  await prisma.product.delete({ where: { id: productId } })
  emitCatalogChanged()
  res.json({ ok: true })
})

adminRouter.post('/upload', async (req, res) => {
  if (!env.CLOUDINARY_URL) throw new HttpError(503, 'Photo upload is not set up (CLOUDINARY_URL is missing). Paste an image link instead.')
  const { dataUrl } = z
    .object({ dataUrl: z.string().max(8_000_000, 'Image is too large (max 5 MB)').regex(/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/, 'Choose a PNG, JPG, WEBP or GIF image') })
    .parse(req.body)
  const result = await cloudinary.uploader.upload(dataUrl, { folder: 'hostel-snacks', resource_type: 'image', transformation: [{ width: 1200, height: 1200, crop: 'limit' }] })
  res.json({ url: result.secure_url })
})

// ---------- Inventory ----------
const inventoryType = z.enum(['RESTOCK', 'ADJUSTMENT'])

adminRouter.get('/inventory/transactions', async (req, res) => {
  const q = z
    .object({ productId: z.string().max(40).optional(), type: inventoryType.optional(), take: z.coerce.number().int().min(1).max(200).default(50), skip: z.coerce.number().int().min(0).default(0) })
    .parse(req.query)
  const where = { productId: q.productId, transactionType: q.type }
  const [rows, total] = await Promise.all([
    prisma.inventoryTransaction.findMany({ where, orderBy: { createdAt: 'desc' }, take: q.take, skip: q.skip, include: { product: { select: { name: true } } } }),
    prisma.inventoryTransaction.count({ where }),
  ])
  res.json({ rows, total })
})

adminRouter.post('/inventory', async (req, res) => {
  const { changes, note } = z
    .object({
      changes: z
        .array(
          z
            .object({
              productId: z.string().min(1).max(40),
              type: z.enum(['RESTOCK', 'ADJUSTMENT']),
              delta: z.number().int().min(-100000).max(100000).optional(),
              set: stockCount.optional(),
              expected: z.number().int().optional(),
            })
            .refine((c) => (c.delta === undefined) !== (c.set === undefined), 'Give either a quantity to add/remove or a new count'),
        )
        .min(1)
        .max(500),
      note: z.string().trim().max(200).optional(),
    })
    .parse(req.body)
  await adjustStock(changes, note)
  res.json({ ok: true })
})

// ---------- Orders ----------
const ORDER_FILTERS = {
  // Everything except orders nobody has paid for yet.
  all: { OR: [{ orderStatus: { not: 'PENDING_PAYMENT' } }, { upiRef: { not: null } }] },
  confirm: { orderStatus: 'PENDING_PAYMENT', upiRef: { not: null } }, // customer says they paid: owner checks the UPI app
  new: { orderStatus: 'PLACED' },
  preparing: { orderStatus: 'PREPARING' },
  ready: { orderStatus: 'READY' },
  completed: { orderStatus: 'COMPLETED' },
  cancelled: { orderStatus: 'CANCELLED' },
  unpaid: { orderStatus: 'PENDING_PAYMENT', upiRef: null }, // placed but no payment reference sent
} satisfies Record<string, Prisma.OrderWhereInput>
const PAGE_SIZE = 25

adminRouter.get('/orders', async (req, res) => {
  const q = z
    .object({
      status: z.enum(Object.keys(ORDER_FILTERS) as [keyof typeof ORDER_FILTERS]).default('all'),
      from: dateKey.optional(),
      to: dateKey.optional(),
      q: z.string().trim().max(60).optional(),
      page: z.coerce.number().int().min(1).default(1),
    })
    .parse(req.query)
  const digits = q.q?.replace(/\D/g, '')
  const search: Prisma.OrderWhereInput[] = q.q
    ? [{ orderNumber: { contains: q.q.toUpperCase() } }, { customerName: { contains: q.q, mode: 'insensitive' } }, ...(digits ? [{ customerPhone: { contains: digits } }, { upiRef: { contains: digits } }] : [])]
    : []
  const where: Prisma.OrderWhereInput = {
    AND: [ORDER_FILTERS[q.status], ...(search.length ? [{ OR: search }] : [])],
    createdAt: { gte: q.from ? istDateToUtc(q.from) : undefined, lt: q.to ? new Date(istDateToUtc(q.to).getTime() + DAY) : undefined },
  }
  const [orders, total, counts] = await Promise.all([
    prisma.order.findMany({ where, orderBy: { createdAt: 'desc' }, take: PAGE_SIZE, skip: (q.page - 1) * PAGE_SIZE, include: { items: true } }),
    prisma.order.count({ where }),
    Promise.all(Object.entries(ORDER_FILTERS).map(async ([key, filter]) => [key, await prisma.order.count({ where: filter })] as const)),
  ])
  res.json({ orders, total, pageSize: PAGE_SIZE, counts: Object.fromEntries(counts) })
})

adminRouter.get('/orders/:id', async (req, res) => {
  const order = await prisma.order.findUnique({ where: { id: id(req.params.id) }, include: { items: true } })
  if (!order) throw new HttpError(404, 'Order not found.')
  res.json(order)
})

/** Owner found the payment in their UPI app. */
adminRouter.post('/orders/:id/confirm-payment', async (req, res) => {
  res.json(await confirmPayment(id(req.params.id)))
})

adminRouter.post('/orders/:id/status', async (req, res) => {
  const { status } = z.object({ status: z.enum(['PREPARING', 'READY', 'COMPLETED']) }).parse(req.body)
  res.json(await setOrderStatus(id(req.params.id), status))
})

adminRouter.post('/orders/:id/cancel', async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3, 'Give a short reason for cancelling').max(200) }).parse(req.body)
  res.json(await cancelOrder(id(req.params.id), reason))
})

// ---------- Analytics ----------
adminRouter.get('/analytics', async (req, res) => {
  const todayKey = istDateKey(new Date())
  const q = z.object({ from: dateKey.optional(), to: dateKey.optional() }).parse(req.query)
  const to = q.to ?? todayKey
  const from = q.from ?? istDateKey(new Date(istDateToUtc(to).getTime() - 29 * DAY))
  const start = istDateToUtc(from)
  const end = new Date(istDateToUtc(to).getTime() + DAY)
  const days = Math.round((end.getTime() - start.getTime()) / DAY)
  if (days < 1 || days > 366) throw new HttpError(400, 'Choose a date range between 1 day and 1 year.')

  const today = istDayStart()
  const sumSince = (since: Date) => prisma.order.aggregate({ where: { ...paid, paidAt: { gte: since } }, _sum: { totalAmount: true }, _count: true })
  const [todayAgg, weekAgg, monthAgg, allTimeOrders, rangeOrders, items] = await Promise.all([
    sumSince(today),
    sumSince(new Date(today.getTime() - 6 * DAY)),
    sumSince(istDateToUtc(todayKey.slice(0, 8) + '01')),
    prisma.order.count({ where: paid }),
    prisma.order.findMany({ where: { ...paid, paidAt: { gte: start, lt: end } }, select: { paidAt: true, totalAmount: true } }),
    prisma.orderItem.findMany({
      where: { order: { ...paid, paidAt: { gte: start, lt: end } } },
      select: { productId: true, productNameSnapshot: true, quantity: true, subtotal: true, product: { select: { name: true, category: { select: { name: true } } } } },
    }),
  ])

  const products = new Map<string, { name: string; quantity: number; revenue: number }>()
  const categories = new Map<string, number>()
  for (const i of items) {
    const p = products.get(i.productId) ?? { name: i.product.name, quantity: 0, revenue: 0 }
    p.quantity += i.quantity
    p.revenue += i.subtotal
    products.set(i.productId, p)
    categories.set(i.product.category.name, (categories.get(i.product.category.name) ?? 0) + i.subtotal)
  }
  const summary = (a: { _sum: { totalAmount: number | null }; _count: number }) => ({ revenue: a._sum.totalAmount ?? 0, orders: a._count })
  res.json({
    today: summary(todayAgg),
    week: summary(weekAgg),
    month: summary(monthAgg),
    allTimeOrders,
    range: { from, to, revenue: rangeOrders.reduce((s, o) => s + o.totalAmount, 0), orders: rangeOrders.length },
    daily: dailySeries(rangeOrders, from, days),
    bestSellers: [...products.values()].sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue).slice(0, 10),
    byCategory: [...categories].map(([name, revenue]) => ({ name, revenue })).sort((a, b) => b.revenue - a.revenue),
  })
})

// ---------- Settings ----------
adminRouter.get('/settings', async (_req, res) => {
  res.json(await getSettings())
})

adminRouter.put('/settings', async (req, res) => {
  const data = settingsSchema.parse(req.body)
  if (data.isOpen && (!data.roomNumber || !data.upiId)) throw new HttpError(400, 'Add the pickup room number and your UPI ID before opening the store.')
  const settings = await prisma.storeSettings.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data })
  emitCatalogChanged()
  res.json(settings)
})

/** One-tap "pause orders" / "open store" switch. */
adminRouter.post('/settings/open', async (req, res) => {
  const { isOpen } = z.object({ isOpen: z.boolean() }).parse(req.body)
  const current = await getSettings() // also creates the row on first use
  if (isOpen && (!current.roomNumber || !current.upiId)) throw new HttpError(400, 'Add the pickup room number and your UPI ID in Settings before opening the store.')
  const settings = await prisma.storeSettings.update({ where: { id: 1 }, data: { isOpen } })
  emitCatalogChanged()
  res.json(settings)
})
