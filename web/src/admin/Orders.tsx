import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { dateTime, rpc, inr, type OrderStatus } from '../lib'
import { Icon, Notice, Spinner, Stepper } from '../ui'
import { PageTitle, StatusBadge, useLiveVersion, type AdminOrder } from './AdminApp'
import type { AdminProduct } from './Products'

type OrdersResponse = { orders: AdminOrder[]; total: number; pageSize: number; counts: Record<string, number> }

// Keys match the server's filters. "Not paid yet" = order placed but the customer hasn't said they paid; hidden from "All".
const TABS = [
  { key: 'all', label: 'All' },
  { key: 'confirm', label: 'Check payment' },
  { key: 'new', label: 'To accept' },
  { key: 'ready', label: 'Ready' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'unpaid', label: 'Not paid yet' },
]
const needsCheck = (o: AdminOrder) => o.orderStatus === 'PENDING_PAYMENT' && !!o.upiRef
const whatsApp = (phone: string) => `https://wa.me/91${phone}`

const NEXT: Partial<Record<OrderStatus, { status: 'PREPARING' | 'READY' | 'COMPLETED'; label: string }>> = {
  PLACED: { status: 'READY', label: 'Accept order' }, // accepted = ready for pickup; there is no packing step
  PREPARING: { status: 'READY', label: 'Mark ready' }, // only old orders from before the packing step was removed
  READY: { status: 'COMPLETED', label: 'Mark picked up' },
}

export default function Orders() {
  const live = useLiveVersion()
  const [params, setParams] = useSearchParams()
  const status = params.get('status') ?? 'all'
  const page = Number(params.get('page') ?? 1)
  const openId = params.get('open')
  const [search, setSearch] = useState(params.get('q') ?? '')
  const [data, setData] = useState<OrdersResponse>()
  const [error, setError] = useState('')
  const [recording, setRecording] = useState(false)
  const set = (changes: Record<string, string | null>) =>
    setParams((p) => { for (const [k, v] of Object.entries(changes)) { if (v) p.set(k, v); else p.delete(k) } return p }, { replace: true })

  const query = new URLSearchParams({ status, page: String(page) })
  for (const k of ['q', 'from', 'to']) { const v = params.get(k); if (v) query.set(k, v) }
  const queryString = query.toString()
  const refresh = useCallback(() => {
    const q = new URLSearchParams(queryString)
    return rpc<OrdersResponse>('admin_orders', { p_status: q.get('status'), p_page: Number(q.get('page')), p_q: q.get('q'), p_from: q.get('from'), p_to: q.get('to') }).then((d) => { setData(d); setError('') }, (e: Error) => setError(e.message))
  }, [queryString])
  useEffect(() => { refresh() }, [refresh, live])

  // Debounced search box -> URL
  useEffect(() => {
    const t = setTimeout(() => { if (search !== (params.get('q') ?? '')) set({ q: search || null, page: null }) }, 350)
    return () => clearTimeout(t)
  }, [search]) // eslint-disable-line react-hooks/exhaustive-deps

  async function act(order: AdminOrder, fn: string, args: Record<string, unknown>) {
    setError('')
    try {
      const result = await rpc(fn, { p_id: order.id, ...args })
      await refresh()
      return result
    } catch (e) {
      setError((e as Error).message)
      throw e
    }
  }

  const open = data?.orders.find((o) => o.id === openId)
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1

  return (
    <div className="animate-rise">
      <PageTitle title="Orders">
        <button type="button" className="btn btn-solid btn-sm" onClick={() => setRecording(true)}><Icon name="plus" size={16} /> Record offline sale</button>
        <button type="button" className="btn btn-sm" onClick={refresh}><Icon name="refresh" size={16} /> Refresh</button>
      </PageTitle>
      <StoreSwitch live={live} />

      <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 lg:mx-0 lg:px-0">
        {TABS.map((t) => (
          <button key={t.key} type="button" className="chip" aria-pressed={status === t.key} onClick={() => set({ status: t.key === 'all' ? null : t.key, page: null })}>
            {t.label} {data && <span className="opacity-60">{data.counts[t.key] ?? 0}</span>}
          </button>
        ))}
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto_auto]">
        <label className="relative">
          <span className="sr-only">Search orders</span>
          <Icon name="search" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-espresso" />
          <input className="input pl-10" type="search" placeholder="Order ID, name or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <label className="flex items-center gap-2 text-sm"><span className="caption">From</span><input type="date" className="input" value={params.get('from') ?? ''} onChange={(e) => set({ from: e.target.value || null, page: null })} /></label>
        <label className="flex items-center gap-2 text-sm"><span className="caption">To</span><input type="date" className="input" value={params.get('to') ?? ''} onChange={(e) => set({ to: e.target.value || null, page: null })} /></label>
      </div>

      {error && <Notice tone="error" className="mt-4">{error}</Notice>}
      {!data ? <Spinner /> : (
        <>
          <ul className="mt-6 space-y-3">
            {data.orders.length === 0 && <li className="py-12 text-center text-espresso">No orders here.</li>}
            {data.orders.map((o, i) => (
              <li key={o.id} className="hairline animate-rise border bg-parchment transition-colors hover:bg-ivory" style={{ animationDelay: `${Math.min(i, 8) * 30}ms` }}>
                <div className="flex flex-wrap items-start gap-x-6 gap-y-3 p-4">
                  <button type="button" onClick={() => set({ open: o.id })} className="min-w-0 flex-1 text-left">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold tracking-wider">{o.orderNumber}</span>
                      <StatusBadge status={o.orderStatus} upiRef={o.upiRef} />
                      {o.source === 'OFFLINE' && <span className="caption">Offline sale</span>}
                      <span className="text-xs text-espresso">{dateTime(o.createdAt)}</span>
                    </div>
                    <p className="mt-2">{o.customerName} · <span className="text-espresso">{o.customerPhone}</span></p>
                    <p className="mt-1 text-sm text-espresso">{o.items.map((it) => `${it.quantity}× ${it.productNameSnapshot}`).join(', ')}</p>
                    {o.upiRef && <p className="mt-1 text-sm">Paid as <b>{o.upiRef}</b></p>}
                  </button>
                  <div className="flex items-center gap-3">
                    <span className="text-lg font-bold tabular-nums">{inr(o.totalAmount)}</span>
                    {o.customerPhone && <a href={whatsApp(o.customerPhone)} target="_blank" rel="noreferrer" className="btn btn-sm">WhatsApp</a>}
                    {needsCheck(o) && (
                      <button type="button" className="btn btn-solid btn-sm" onClick={() => act(o, 'admin_confirm_payment', {}).catch(() => {})}>Payment received</button>
                    )}
                    {NEXT[o.orderStatus] && (
                      <button type="button" className="btn btn-solid btn-sm" onClick={() => act(o, 'admin_set_status', { p_status: NEXT[o.orderStatus]!.status }).catch(() => {})}>
                        {NEXT[o.orderStatus]!.label}
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <div className="mt-6 flex items-center justify-center gap-3">
              <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => set({ page: String(page - 1) })}><Icon name="left" size={16} /> Newer</button>
              <span className="caption">Page {page} of {pages}</span>
              <button type="button" className="btn btn-sm" disabled={page >= pages} onClick={() => set({ page: String(page + 1) })}>Older <Icon name="right" size={16} /></button>
            </div>
          )}
        </>
      )}

      {recording && <RecordSale onClose={() => setRecording(false)} onSaved={() => { setRecording(false); refresh() }} />}
      {openId && <OrderDrawer key={openId} id={openId} initial={open} onClose={() => set({ open: null })} act={act} live={live} />}
    </div>
  )
}

/** Open / pause the store. Paused = customers can browse but not order. */
function StoreSwitch({ live }: { live: number }) {
  const [isOpen, setIsOpen] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const refresh = useCallback(() => rpc<{ isOpen: boolean }>('admin_dashboard').then((d) => setIsOpen(d.isOpen), (e: Error) => setError(e.message)), [])
  useEffect(() => { refresh() }, [refresh, live])

  async function toggle() {
    setBusy(true)
    setError('')
    try {
      await rpc('admin_set_open', { p_is_open: !isOpen })
      await refresh()
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }

  if (isOpen === undefined) return error ? <Notice tone="error" className="mb-6">{error}</Notice> : null
  return (
    <section className={`mb-6 flex flex-wrap items-center justify-between gap-4 p-5 ${isOpen ? 'bg-onyx text-parchment' : 'hairline border bg-ivory'}`}>
      <div>
        <p className="flex items-center gap-2 text-lg font-bold uppercase">
          <span className={`h-2.5 w-2.5 rounded-full ${isOpen ? 'animate-pulse-dot bg-saffron' : 'bg-walnut'}`} />
          Store is {isOpen ? 'open' : 'closed'}
        </p>
        <p className={`text-sm ${isOpen ? 'text-parchment/75' : 'text-espresso'}`}>{isOpen ? 'Customers can place orders.' : 'Customers can browse, but cannot order.'}</p>
        {error && <p className="mt-1 text-sm text-danger">{error}</p>}
      </div>
      <button type="button" onClick={toggle} disabled={busy} className={`btn ${isOpen ? 'btn-light' : 'btn-solid'}`}>
        <Icon name="power" size={18} /> {isOpen ? 'Pause orders' : 'Open store'}
      </button>
    </section>
  )
}

function OrderDrawer({ id, initial, onClose, act, live }: { id: string; initial?: AdminOrder; onClose: () => void; act: (o: AdminOrder, fn: string, args: Record<string, unknown>) => Promise<unknown>; live: number }) {
  const [order, setOrder] = useState<AdminOrder | undefined>(initial)
  const [cancelling, setCancelling] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [done, setDone] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const reload = useCallback(() => rpc<AdminOrder>('admin_order', { p_id: id }).then(setOrder, (e: Error) => setError(e.message)), [id])
  useEffect(() => { reload() }, [reload, live])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function run(fn: string, args: Record<string, unknown>) {
    setBusy(true)
    setError('')
    try {
      await act(order!, fn, args)
      await reload()
      setCancelling(false)
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }

  async function remove() {
    setBusy(true)
    setError('')
    try {
      const { itemsBack } = (await act(order!, 'admin_remove_order', { p_reason: reason })) as { itemsBack: number }
      await reload()
      setRemoving(false)
      setDone(itemsBack
        ? `Removed from sales. ${itemsBack} ${itemsBack === 1 ? 'item is' : 'items are'} back in stock.`
        : 'Removed from sales. Stock was not changed, because this order never took anything out of stock.')
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }

  const next = order && NEXT[order.orderStatus]
  const canCancel = order && ['PENDING_PAYMENT', 'PLACED', 'PREPARING', 'READY'].includes(order.orderStatus)
  const times: [string, string | null][] = order
    ? [['Placed', order.createdAt], ['Customer paid', order.paymentSubmittedAt], ['Paid', order.paidAt], ['You accepted', order.acceptedAt], ['Preparing', order.preparingAt], ['Ready', order.readyAt], ['Completed', order.completedAt], ['Cancelled', order.cancelledAt]]
    : []

  return (
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-modal="true" aria-label="Order details">
      <button type="button" className="absolute inset-0 animate-fade bg-roast/60" onClick={onClose} aria-label="Close" />
      <div className="relative h-full w-full max-w-lg animate-slide overflow-y-auto bg-parchment p-6">
        <button type="button" onClick={onClose} className="absolute top-4 right-4 flex h-10 w-10 items-center justify-center" aria-label="Close"><Icon name="x" /></button>
        {!order ? <Spinner /> : (
          <>
            <p className="caption">Order</p>
            <h2 className="display mt-2 text-5xl tracking-normal">{order.orderNumber}</h2>
            <div className="mt-3 flex flex-wrap gap-2"><StatusBadge status={order.orderStatus} upiRef={order.upiRef} /></div>

            <div className="hairline mt-6 space-y-1 border-t pt-4">
              <p className="text-lg">{order.customerName}</p>
              {order.customerPhone && (
                <div className="flex flex-wrap items-center gap-4">
                  <a href={`tel:${order.customerPhone}`} className="inline-flex items-center gap-2 text-sm hover:underline"><Icon name="phone" size={16} /> {order.customerPhone}</a>
                  <a href={whatsApp(order.customerPhone)} target="_blank" rel="noreferrer" className="btn btn-sm">Message on WhatsApp</a>
                </div>
              )}
            </div>

            <ul className="hairline mt-4 space-y-2 border-t pt-4 text-sm">
              {order.items.map((i) => (
                <li key={i.id} className="flex justify-between gap-3">
                  <span><b className="tabular-nums">{i.quantity} ×</b> {i.productNameSnapshot} <span className="text-espresso">@ {inr(i.unitPriceSnapshot)}</span></span>
                  <span className="tabular-nums">{inr(i.subtotal)}</span>
                </li>
              ))}
              <li className="hairline flex justify-between border-t pt-2 text-lg font-bold"><span>Total</span><span>{inr(order.totalAmount)}</span></li>
            </ul>

            <dl className="hairline mt-4 grid grid-cols-2 gap-x-4 gap-y-1 border-t pt-4 text-sm">
              {times.filter(([, t]) => t).map(([label, t]) => (
                <div key={label} className="contents"><dt className="text-espresso">{label}</dt><dd>{dateTime(t!)}</dd></div>
              ))}
              {order.source === 'OFFLINE'
                ? <><dt className="text-espresso">Payment</dt><dd className="font-bold">Offline sale</dd></>
                : <><dt className="text-espresso">Name on UPI</dt><dd className="font-bold">{order.upiRef ?? 'Not sent yet'}</dd></>}
            </dl>
            {order.cancelReason && <Notice className="mt-4">Cancel reason: {order.cancelReason}</Notice>}
            {error && <Notice tone="error" className="mt-4">{error}</Notice>}
            {done && <Notice tone="ok" className="mt-4">{done}</Notice>}

            <div className="mt-6 space-y-3">
              {needsCheck(order) && (
                <div className="space-y-3 border-l-2 border-saffron bg-saffron/10 p-4">
                  <p className="text-sm">
                    Open your UPI app and look for <b>{inr(order.totalAmount)}</b> from <b>{order.upiRef}</b>, or check their screenshot. Only confirm once you see the money.
                  </p>
                  <button type="button" disabled={busy} className="btn btn-solid w-full" onClick={() => run('admin_confirm_payment', {})}><Icon name="check" size={18} /> Payment received</button>
                  <button type="button" disabled={busy} className="btn w-full" onClick={() => { setReason('Payment not received. If you did pay, show your payment screenshot at the store.'); setCancelling(true) }}>Not received</button>
                </div>
              )}
              {next && <button type="button" disabled={busy} className="btn btn-solid w-full" onClick={() => run('admin_set_status', { p_status: next.status })}>{next.label}</button>}
              {canCancel && !cancelling && <button type="button" className="btn w-full border-danger text-danger hover:bg-danger hover:text-parchment" onClick={() => setCancelling(true)}>Cancel order</button>}
              {order.orderStatus === 'COMPLETED' && !removing && (
                <button type="button" className="btn w-full border-danger text-danger hover:bg-danger hover:text-parchment" onClick={() => { setReason(''); setRemoving(true) }}>
                  <Icon name="trash" size={16} /> Remove order (recorded by mistake)
                </button>
              )}
              {removing && (
                <div className="animate-fade space-y-3 border border-danger p-4">
                  <p className="text-sm">
                    This takes <b>{inr(order.totalAmount)}</b> out of your sales and moves the order to the Cancelled tab.{' '}
                    {order.source === 'OFFLINE'
                      ? 'The items it took out of stock go back in.'
                      : <>Website orders never took items out of stock, so stock stays the same. If the customer paid, give the money back yourself.</>}
                  </p>
                  <input className="input" placeholder={order.source === 'OFFLINE' ? 'Reason (optional)' : 'Reason (optional, the customer sees it)'} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
                  <div className="flex gap-2">
                    <button type="button" disabled={busy} className="btn flex-1 border-danger bg-danger text-parchment hover:bg-danger/90" onClick={remove}>{busy ? 'Removing…' : 'Remove order'}</button>
                    <button type="button" className="btn flex-1" onClick={() => setRemoving(false)}>Keep order</button>
                  </div>
                </div>
              )}
              {cancelling && (
                <div className="animate-fade space-y-3 border border-danger p-4">
                  <p className="text-sm">
                    {order.paidAt
                      ? <>You confirmed this payment, so send <b>{inr(order.totalAmount)}</b> back to {order.customerPhone} by UPI yourself. Stock is not changed: adjust it on the Stock page if needed.</>
                      : 'The customer sees this reason on their order page.'}
                  </p>
                  <textarea className="input" rows={2} placeholder="Reason (shown to the customer)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
                  <div className="flex gap-2">
                    <button type="button" disabled={busy || reason.trim().length < 3} className="btn flex-1 border-danger bg-danger text-parchment hover:bg-danger/90" onClick={() => run('admin_cancel_order', { p_reason: reason })}>{busy ? 'Cancelling…' : 'Confirm cancel'}</button>
                    <button type="button" className="btn flex-1" onClick={() => setCancelling(false)}>Keep order</button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/** A sale made outside the website: pick what was sold, and it counts in sales right away. */
function RecordSale({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [products, setProducts] = useState<AdminProduct[]>()
  const [qty, setQty] = useState<Record<string, number>>({})
  const [price, setPrice] = useState<Record<string, string>>({}) // custom selling price per product; blank = menu price
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { rpc<AdminProduct[]>('admin_products').then(setProducts, (e: Error) => setError(e.message)) }, [])

  const lines = Object.entries(qty).filter(([, n]) => n > 0)
  const unitPrice = (id: string) => (price[id]?.trim() ? Number(price[id]) : products?.find((p) => p.id === id)?.price ?? 0)
  const total = lines.reduce((sum, [id, n]) => sum + unitPrice(id) * n, 0)
  const badPrice = lines.some(([id]) => !Number.isInteger(unitPrice(id)) || unitPrice(id) < 0)
  const shown = products?.filter((p) => qty[p.id] || p.name.toLowerCase().includes(search.trim().toLowerCase()))

  async function save() {
    setBusy(true)
    setError('')
    try {
      await rpc('admin_record_sale', { p_name: name, p_phone: phone, p_items: lines.map(([productId, quantity]) => ({ productId, quantity, price: unitPrice(productId) })) })
      onSaved()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-modal="true" aria-label="Record offline sale">
      <button type="button" className="absolute inset-0 animate-fade bg-roast/60" onClick={onClose} aria-label="Close" />
      <div className="relative flex h-full w-full max-w-lg animate-slide flex-col bg-parchment">
        <div className="space-y-3 p-6 pb-3">
          <button type="button" onClick={onClose} className="absolute top-4 right-4 flex h-10 w-10 items-center justify-center" aria-label="Close"><Icon name="x" /></button>
          <h2 className="display text-4xl tracking-normal">Offline sale</h2>
          <p className="text-sm text-espresso">For things sold outside the website. It is counted in sales straight away. Change the ₹ box if you sold it for a different price. The items are taken out of stock.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <input className="input" placeholder="Customer name (optional)" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
            <input className="input" placeholder="Phone (optional)" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={16} />
          </div>
          <input className="input" type="search" placeholder="Search products" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <ul className="flex-1 space-y-2 overflow-y-auto px-6">
          {!shown ? <Spinner /> : shown.map((p) => (
            <li key={p.id} className="hairline flex flex-wrap items-center justify-between gap-3 border-b py-2">
              <span className="min-w-0 text-sm">{p.name} <span className="text-espresso">{inr(p.price)} · {p.stock ? `${p.stock} in stock` : <b className="text-danger">out of stock</b>}</span></span>
              {qty[p.id] ? (
                <div className="flex shrink-0 items-center gap-2">
                  <label className="flex items-center gap-1 text-sm">
                    <span className="text-espresso">₹</span>
                    <input className="input h-10 w-20 px-2 text-right" type="number" min={0} step={1} inputMode="numeric" aria-label={`Price for ${p.name}`}
                      value={price[p.id] ?? String(p.price)} onChange={(e) => setPrice({ ...price, [p.id]: e.target.value })} />
                  </label>
                  <div className="w-32"><Stepper value={qty[p.id]} max={Math.min(50, p.stock)} onChange={(n) => setQty({ ...qty, [p.id]: n })} label={p.name} /></div>
                </div>
              ) : <button type="button" className="btn btn-sm shrink-0" disabled={p.stock === 0} onClick={() => setQty({ ...qty, [p.id]: 1 })}><Icon name="plus" size={16} /> Add</button>}
            </li>
          ))}
        </ul>
        <div className="hairline space-y-3 border-t p-6">
          {error && <Notice tone="error">{error}</Notice>}
          <button type="button" className="btn btn-solid w-full" disabled={busy || lines.length === 0 || badPrice} onClick={save}>
            {busy ? 'Saving…' : `Record sale · ${inr(total)}`}
          </button>
        </div>
      </div>
    </div>
  )
}
