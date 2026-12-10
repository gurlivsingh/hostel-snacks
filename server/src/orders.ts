// Order lifecycle. Payment is a direct UPI transfer to the owner, so a person checks every payment:
//  1. The customer places the order (PENDING_PAYMENT), pays the UPI QR, then sends the 12-digit UPI reference (UTR).
//  2. The owner checks their UPI app and marks it received (PLACED) or cancels it.
//  3. Orders never change stock. The owner keeps stock up to date by hand in the admin stock portal.
import { randomInt } from 'node:crypto'
import { prisma, getSettings, HttpError } from './db.js'
import type { Order, OrderItem, OrderStatus, StoreSettings } from './generated/prisma/client.js'
import { emitOrderStatus, emitToAdmins } from './realtime.js'

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no 0/O or 1/I look-alikes
const newOrderNumber = () => 'SN' + Array.from({ length: 6 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('')

/** What a customer may see about their own order. Pickup details only once the owner has confirmed payment. */
export function publicOrder(order: Order & { items: OrderItem[] }, s: StoreSettings) {
  return {
    orderNumber: order.orderNumber,
    customerName: order.customerName,
    totalAmount: order.totalAmount,
    orderStatus: order.orderStatus,
    upiRef: order.upiRef,
    createdAt: order.createdAt,
    paymentSubmittedAt: order.paymentSubmittedAt,
    paidAt: order.paidAt,
    preparingAt: order.preparingAt,
    readyAt: order.readyAt,
    completedAt: order.completedAt,
    cancelledAt: order.cancelledAt,
    cancelReason: order.cancelReason,
    items: order.items.map((i) => ({ name: i.productNameSnapshot, unitPrice: i.unitPriceSnapshot, quantity: i.quantity, subtotal: i.subtotal })),
    payTo: order.orderStatus === 'PENDING_PAYMENT' ? { upiId: s.upiId, upiName: s.upiName || s.storeName } : null,
    pickup:
      order.paidAt && order.orderStatus !== 'CANCELLED'
        ? { storeName: s.storeName, hostelName: s.hostelName, roomNumber: s.roomNumber, instructions: s.pickupInstructions, contactNumber: s.contactNumber }
        : null,
  }
}

const loadOrder = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, include: { items: true } })

/** Push the latest state of an order to the admin panel and to the customer watching it. */
async function broadcast(orderId: string, event: 'order:new' | 'order:updated' = 'order:updated') {
  const [order, settings] = await Promise.all([loadOrder(orderId), getSettings()])
  emitToAdmins(event, order)
  emitOrderStatus(order.orderNumber, publicOrder(order, settings))
  return order
}

export async function createOrder(input: { name: string; phone: string; items: { productId: string; quantity: number }[] }) {
  const settings = await getSettings()
  if (!settings.isOpen) throw new HttpError(409, 'The store is closed right now, so new orders are paused.')
  if (!settings.roomNumber || !settings.upiId) throw new HttpError(409, 'The store is not ready to take orders yet.')

  const wanted = new Map<string, number>()
  for (const { productId, quantity } of input.items) wanted.set(productId, (wanted.get(productId) ?? 0) + quantity)

  // Prices, totals and stock all come from the database, never from the browser.
  const products = await prisma.product.findMany({ where: { id: { in: [...wanted.keys()] } } })
  if (products.length !== wanted.size) throw new HttpError(409, 'Some items in your cart are no longer sold. Please review your cart.')
  const items = products.map((p) => {
    const quantity = wanted.get(p.id)!
    if (!p.isActive) throw new HttpError(409, `${p.name} is no longer available. Please remove it from your cart.`)
    if (quantity > p.stock)
      throw new HttpError(409, p.stock > 0 ? `Only ${p.stock} × ${p.name} left. Please update your cart.` : `${p.name} is out of stock. Please remove it from your cart.`)
    return { productId: p.id, productNameSnapshot: p.name, unitPriceSnapshot: p.price, quantity, subtotal: p.price * quantity }
  })
  const totalAmount = items.reduce((sum, i) => sum + i.subtotal, 0)
  if (totalAmount < settings.minOrderValue) throw new HttpError(409, `The minimum order value is ₹${settings.minOrderValue}.`)

  for (let attempt = 1; ; attempt++) {
    try {
      const order = await prisma.order.create({
        data: { orderNumber: newOrderNumber(), customerName: input.name, customerPhone: input.phone, totalAmount, items: { create: items } },
        include: { items: true },
      })
      return publicOrder(order, settings)
    } catch (err) {
      if (attempt >= 3 || (err as { code?: string }).code !== 'P2002') throw err // P2002 here = order number collision
    }
  }
}

/** The customer says they paid and gives the UPI reference. The owner is alerted to check it. Can be corrected until confirmed. */
export async function submitPayment(orderNumber: string, phone: string, upiRef: string) {
  const order = await prisma.order.findUnique({ where: { orderNumber } })
  if (!order || order.customerPhone !== phone) throw new HttpError(404, 'No order found with that order ID and mobile number.')
  try {
    const { count } = await prisma.order.updateMany({
      where: { id: order.id, orderStatus: 'PENDING_PAYMENT' },
      data: { upiRef, paymentSubmittedAt: new Date() },
    })
    if (!count) throw new HttpError(409, 'This order is no longer waiting for payment.')
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') throw new HttpError(409, 'That UPI reference number was already used for another order. Check the number in your payment app.')
    throw err
  }
  const updated = await broadcast(order.id, order.upiRef ? 'order:updated' : 'order:new')
  return publicOrder(updated, await getSettings())
}

/** Owner checked their UPI app and the money is there. */
export async function confirmPayment(orderId: string) {
  const { count } = await prisma.order.updateMany({
    where: { id: orderId, orderStatus: 'PENDING_PAYMENT', upiRef: { not: null } },
    data: { orderStatus: 'PLACED', paidAt: new Date() },
  })
  if (!count) throw new HttpError(409, 'This order is not waiting for a payment check. It may have just changed, so please refresh.')
  return broadcast(orderId)
}

const CANCELLABLE: OrderStatus[] = ['PENDING_PAYMENT', 'PLACED', 'PREPARING', 'READY']

/** Cancels an order. Money is not moved automatically: if the customer paid, the owner refunds them by UPI. */
export async function cancelOrder(orderId: string, reason: string) {
  const { count } = await prisma.order.updateMany({
    where: { id: orderId, orderStatus: { in: CANCELLABLE } },
    data: { orderStatus: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason },
  })
  if (!count) throw new HttpError(409, 'This order can no longer be cancelled. It may have just changed, so please refresh.')
  return broadcast(orderId)
}

const NEXT_FROM: Record<'PREPARING' | 'READY' | 'COMPLETED', OrderStatus[]> = {
  PREPARING: ['PLACED'],
  READY: ['PLACED', 'PREPARING'],
  COMPLETED: ['PLACED', 'PREPARING', 'READY'],
}

export async function setOrderStatus(orderId: string, status: keyof typeof NEXT_FROM) {
  const now = new Date()
  const stamp = status === 'PREPARING' ? { preparingAt: now } : status === 'READY' ? { readyAt: now } : { completedAt: now }
  const { count } = await prisma.order.updateMany({ where: { id: orderId, orderStatus: { in: NEXT_FROM[status] } }, data: { orderStatus: status, ...stamp } })
  if (!count) throw new HttpError(409, 'This order cannot move to that status. It may have just changed, so please refresh.')
  return broadcast(orderId)
}

export async function findOrderForCustomer(orderNumber: string, phone: string) {
  const order = await prisma.order.findUnique({ where: { orderNumber }, include: { items: true } })
  if (!order || order.customerPhone !== phone) throw new HttpError(404, 'No order found with that order ID and mobile number.')
  return publicOrder(order, await getSettings())
}
