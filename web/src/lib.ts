import { io, type Socket } from 'socket.io-client'

// ---------- API ----------
export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message)
  }
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      headers: { 'x-requested-with': 'fetch', ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    })
  } catch {
    throw new ApiError('Network problem. Check your connection and try again.', 0)
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (res.status === 401 && path.startsWith('/api/admin') && path !== '/api/admin/login') window.dispatchEvent(new Event('admin:logged-out'))
    throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status)
  }
  return data as T
}

let shared: Socket | undefined
/** One shared real-time connection for the storefront. */
export const getSocket = () => (shared ??= io())

// ---------- Formatting ----------
export const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`
export const dateTime = (d: string | Date) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
export const time = (d: string | Date) => new Date(d).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
/** Ask Cloudinary for a right-sized, modern-format image; other URLs pass through. */
export const sizedImage = (url: string, width: number) =>
  url.includes('res.cloudinary.com/') && url.includes('/upload/') ? url.replace('/upload/', `/upload/f_auto,q_auto,c_limit,w_${width}/`) : url

// ---------- Local storage (per-device conveniences only; failures are ignored) ----------
export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}
export function save(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* private mode or full storage */ }
}

export type RecentOrder = { orderNumber: string; phone: string; createdAt: string }
export const recentOrders = () => load<RecentOrder[]>('orders.v1', [])
export function rememberOrder(orderNumber: string, phone: string) {
  save('orders.v1', [{ orderNumber, phone, createdAt: new Date().toISOString() }, ...recentOrders().filter((o) => o.orderNumber !== orderNumber)].slice(0, 10))
}

// ---------- Types ----------
export type Product = {
  id: string; name: string; description: string; price: number; mrp: number | null; imageUrl: string | null
  categoryId: string; isFeatured: boolean; available: number; lowStock: boolean
}
export type Category = { id: string; name: string }
export type StoreInfo = { storeName: string; logoUrl: string | null; hostelName: string; contactNumber: string; isOpen: boolean; minOrderValue: number }
export type StoreData = { store: StoreInfo; categories: Category[]; products: Product[] }

export type OrderStatus = 'PENDING_PAYMENT' | 'PLACED' | 'PREPARING' | 'READY' | 'COMPLETED' | 'CANCELLED'
export type PublicOrder = {
  orderNumber: string; customerName: string; totalAmount: number; orderStatus: OrderStatus; upiRef: string | null
  createdAt: string; paymentSubmittedAt: string | null; paidAt: string | null; preparingAt: string | null; readyAt: string | null
  completedAt: string | null; cancelledAt: string | null; cancelReason: string | null
  items: { name: string; unitPrice: number; quantity: number; subtotal: number }[]
  payTo: { upiId: string; upiName: string } | null
  pickup: { storeName: string; hostelName: string; roomNumber: string; instructions: string; contactNumber: string } | null
}
export type CheckoutResponse = { order: PublicOrder; phone: string }

export const ORDER_LABEL: Record<OrderStatus, string> = {
  PENDING_PAYMENT: 'Waiting for payment', PLACED: 'Order placed', PREPARING: 'Preparing', READY: 'Ready for pickup',
  COMPLETED: 'Completed', CANCELLED: 'Cancelled',
}

/** Standard UPI payment link: any UPI app opens it with the amount and note filled in. The QR code encodes the same link. */
export const upiLink = (payTo: { upiId: string; upiName: string }, amount: number, orderNumber: string) =>
  `upi://pay?pa=${payTo.upiId}&pn=${encodeURIComponent(payTo.upiName)}&am=${amount}&cu=INR&tn=${encodeURIComponent(`Order ${orderNumber}`)}`

/** "123456789012" -> "1234 5678 9012" */
export const spacedRef = (ref: string) => ref.replace(/(\d{4})(?=\d)/g, '$1 ')
