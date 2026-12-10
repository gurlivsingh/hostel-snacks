import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { prisma, getSettings } from '../db.js'
import { thresholdOf } from '../inventory.js'
import { createOrder, findOrderForCustomer, submitPayment } from '../orders.js'
import { checkoutSchema, orderNumberSchema, phoneSchema, upiRefSchema } from '../validation.js'

// Limits are per IP and generous on purpose: everyone on the hostel Wi-Fi shares one public IP.
export const limiter = (minutes: number, limit: number, error: string, skipSuccessfulRequests = false) =>
  rateLimit({ windowMs: minutes * 60_000, limit, skipSuccessfulRequests, standardHeaders: 'draft-8', legacyHeaders: false, message: { error } })

export const publicRouter = Router()

/** Everything the storefront needs in one request: store status, categories and live availability. */
publicRouter.get('/store', async (_req, res) => {
  const [s, categories, products] = await Promise.all([
    getSettings(),
    prisma.category.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true } }),
    prisma.product.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }),
  ])
  res.set('Cache-Control', 'no-store').json({
    store: { storeName: s.storeName, logoUrl: s.logoUrl, hostelName: s.hostelName, contactNumber: s.contactNumber, isOpen: s.isOpen && !!s.roomNumber && !!s.upiId, minOrderValue: s.minOrderValue },
    categories,
    products: products.map((p) => ({
      id: p.id, name: p.name, description: p.description, price: p.price, mrp: p.mrp, imageUrl: p.imageUrl,
      categoryId: p.categoryId, isFeatured: p.isFeatured, available: p.stock, lowStock: p.stock > 0 && p.stock <= thresholdOf(p, s),
    })),
  })
})

publicRouter.post('/checkout', limiter(10, 200, 'Too many orders from this network. Please wait a few minutes.'), async (req, res) => {
  const input = checkoutSchema.parse(req.body)
  res.status(201).json({ order: await createOrder(input), phone: input.phone })
})

/** "I've paid": the customer sends the UPI reference so the owner can match it in their UPI app. */
publicRouter.post('/orders/payment', limiter(10, 300, 'Too many attempts. Please wait a few minutes.'), async (req, res) => {
  const b = z.object({ orderNumber: orderNumberSchema, phone: phoneSchema, upiRef: upiRefSchema }).parse(req.body)
  res.json(await submitPayment(b.orderNumber, b.phone, b.upiRef))
})

publicRouter.post('/orders/track', limiter(10, 300, 'Too many lookups. Please wait a few minutes.'), async (req, res) => {
  const { orderNumber, phone } = z.object({ orderNumber: orderNumberSchema, phone: phoneSchema }).parse(req.body)
  res.json(await findOrderForCustomer(orderNumber, phone))
})
