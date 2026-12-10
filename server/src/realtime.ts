import type { Server as HttpServer } from 'node:http'
import { Server } from 'socket.io'
import { tokenFromCookies, verifyToken } from './auth.js'
import { prisma } from './db.js'
import { normalizePhone } from './validation.js'

let io: Server | undefined

export function initRealtime(server: HttpServer, corsOrigins: string[]) {
  io = new Server(server, corsOrigins.length ? { cors: { origin: corsOrigins, credentials: true } } : {})
  io.on('connection', (socket) => {
    if (verifyToken(tokenFromCookies(socket.handshake.headers.cookie))) socket.join('admins')

    // A customer follows their own order's status; they must know its order number and mobile number.
    let attempts = 0
    socket.on('order:watch', async (data: unknown, ack?: (ok: boolean) => void) => {
      const { orderNumber, phone } = (data ?? {}) as Record<string, unknown>
      if (++attempts > 10 || typeof orderNumber !== 'string' || typeof phone !== 'string') return ack?.(false)
      const order = await prisma.order.findUnique({ where: { orderNumber: orderNumber.toUpperCase() }, select: { customerPhone: true, orderNumber: true } }).catch(() => null)
      const ok = !!order && order.customerPhone === normalizePhone(phone)
      if (ok) socket.join(`order:${order.orderNumber}`)
      ack?.(ok)
    })
  })
}

export const emitToAdmins = (event: 'order:new' | 'order:updated', payload: unknown) => io?.to('admins').emit(event, payload)
export const emitOrderStatus = (orderNumber: string, payload: unknown) => io?.to(`order:${orderNumber}`).emit('order:status', payload)
/** Tells every open storefront to refetch products, stock and store status. */
export const emitCatalogChanged = () => io?.emit('catalog:changed')
