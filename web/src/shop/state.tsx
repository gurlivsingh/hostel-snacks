import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { load, rpc, save, supabase, type Product, type StoreData } from '../lib'

// ---------- Catalogue: fetched once, then refreshed live whenever the owner changes a product or its stock ----------
type StoreState = { data?: StoreData; error?: string; reload: () => void }
const StoreContext = createContext<StoreState>({ reload: () => {} })
export const useStore = () => useContext(StoreContext)

export function StoreProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<StoreData>()
  const [error, setError] = useState<string>()
  const reload = useCallback(() => {
    rpc<StoreData>('get_store').then((d) => { setData(d); setError(undefined) }, (e: Error) => setError(e.message))
  }, [])

  useEffect(() => {
    reload()
    let timer: ReturnType<typeof setTimeout>
    const soon = () => { clearTimeout(timer); timer = setTimeout(reload, 250) }
    const onVisible = () => document.visibilityState === 'visible' && soon()
    const channel = supabase
      .channel(`store-${crypto.randomUUID()}`) // unique name: React's dev double-mount must not reuse a closing channel
      .on('postgres_changes', { event: '*', schema: 'public', table: 'Product' }, soon)
      .subscribe((status) => status === 'SUBSCRIBED' && soon()) // also catches up after a reconnect
    const poll = setInterval(() => document.visibilityState === 'visible' && reload(), 60_000) // store open/closed is not pushed live
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearTimeout(timer)
      clearInterval(poll)
      supabase.removeChannel(channel)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [reload])

  useEffect(() => { if (data) document.title = data.store.storeName }, [data])
  return <StoreContext.Provider value={{ data, error, reload }}>{children}</StoreContext.Provider>
}

// ---------- Cart: product id -> quantity, kept in this browser across refreshes ----------
export type CartLine = { product: Product; quantity: number; problem?: string }
type CartState = {
  quantities: Record<string, number>
  lines: CartLine[]
  missing: string[] // ids in the cart that are no longer sold
  count: number
  total: number
  hasProblems: boolean
  setQuantity: (productId: string, quantity: number) => void
  fixQuantities: () => void
  clear: () => void
}
const CartContext = createContext<CartState | null>(null)
export const useCart = () => useContext(CartContext)!

export function CartProvider({ children }: { children: ReactNode }) {
  const { data } = useStore()
  const [quantities, setQuantities] = useState<Record<string, number>>(() => load('cart.v1', {}))
  useEffect(() => save('cart.v1', quantities), [quantities])

  // Keep tabs in sync: a cart change in one tab shows in the others.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === 'cart.v1' && setQuantities(load('cart.v1', {}))
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const value = useMemo<CartState>(() => {
    const byId = new Map(data?.products.map((p) => [p.id, p]))
    const lines: CartLine[] = []
    const missing: string[] = []
    for (const [id, quantity] of Object.entries(quantities)) {
      const product = byId.get(id)
      if (!product) { if (data) missing.push(id); continue }
      const problem = product.available === 0 ? 'Out of stock now' : quantity > product.available ? `Only ${product.available} left` : undefined
      lines.push({ product, quantity, problem })
    }
    const setQuantity = (productId: string, quantity: number) =>
      setQuantities((q) => {
        const next = { ...q }
        if (quantity <= 0) delete next[productId]
        else next[productId] = Math.min(quantity, 50)
        return next
      })
    return {
      quantities,
      lines,
      missing,
      count: lines.reduce((n, l) => n + l.quantity, 0),
      total: lines.reduce((n, l) => n + l.quantity * l.product.price, 0),
      hasProblems: missing.length > 0 || lines.some((l) => l.problem),
      setQuantity,
      fixQuantities: () =>
        setQuantities(Object.fromEntries(lines.filter((l) => l.product.available > 0).map((l) => [l.product.id, Math.min(l.quantity, l.product.available)]))),
      clear: () => setQuantities({}),
    }
  }, [quantities, data])

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>
}
