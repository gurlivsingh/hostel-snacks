import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { dateTime, rpc, inr, spacedRef, type OrderStatus } from '../lib'
import { Icon, Notice, Spinner } from '../ui'
import { PageTitle, StatusBadge, useLiveVersion, type AdminOrder } from './AdminApp'

type OrdersResponse = { orders: AdminOrder[]; total: number; pageSize: number; counts: Record<string, number> }

// Keys match the server's filters. "Not paid yet" = order placed but no UPI reference sent; hidden from "All".
const TABS = [
  { key: 'all', label: 'All' },
  { key: 'confirm', label: 'Check payment' },
  { key: 'new', label: 'Paid · new' },
  { key: 'preparing', label: 'Preparing' },
  { key: 'ready', label: 'Ready' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'unpaid', label: 'Not paid yet' },
]
const needsCheck = (o: AdminOrder) => o.orderStatus === 'PENDING_PAYMENT' && !!o.upiRef

const NEXT: Partial<Record<OrderStatus, { status: 'PREPARING' | 'READY' | 'COMPLETED'; label: string }>> = {
  PLACED: { status: 'PREPARING', label: 'Start preparing' },
  PREPARING: { status: 'READY', label: 'Mark ready' },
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
      await rpc(fn, { p_id: order.id, ...args })
      await refresh()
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
        <button type="button" className="btn btn-sm" onClick={refresh}><Icon name="refresh" size={16} /> Refresh</button>
      </PageTitle>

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
          <input className="input pl-10" type="search" placeholder="Order ID, name, phone or UPI ref" value={search} onChange={(e) => setSearch(e.target.value)} />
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
                      <span className="text-xs text-espresso">{dateTime(o.createdAt)}</span>
                    </div>
                    <p className="mt-2">{o.customerName} · <span className="text-espresso">{o.customerPhone}</span></p>
                    <p className="mt-1 text-sm text-espresso">{o.items.map((it) => `${it.quantity}× ${it.productNameSnapshot}`).join(', ')}</p>
                    {o.upiRef && <p className="mt-1 text-sm">UPI ref <b className="tracking-wider tabular-nums">{spacedRef(o.upiRef)}</b></p>}
                  </button>
                  <div className="flex items-center gap-3">
                    <span className="text-lg font-bold tabular-nums">{inr(o.totalAmount)}</span>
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

      {openId && <OrderDrawer key={openId} id={openId} initial={open} onClose={() => set({ open: null })} act={act} live={live} />}
    </div>
  )
}

function OrderDrawer({ id, initial, onClose, act, live }: { id: string; initial?: AdminOrder; onClose: () => void; act: (o: AdminOrder, fn: string, args: Record<string, unknown>) => Promise<void>; live: number }) {
  const [order, setOrder] = useState<AdminOrder | undefined>(initial)
  const [cancelling, setCancelling] = useState(false)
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

  const next = order && NEXT[order.orderStatus]
  const canCancel = order && ['PENDING_PAYMENT', 'PLACED', 'PREPARING', 'READY'].includes(order.orderStatus)
  const times: [string, string | null][] = order
    ? [['Placed', order.createdAt], ['Customer paid', order.paymentSubmittedAt], ['You confirmed', order.paidAt], ['Preparing', order.preparingAt], ['Ready', order.readyAt], ['Completed', order.completedAt], ['Cancelled', order.cancelledAt]]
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
              <a href={`tel:${order.customerPhone}`} className="inline-flex items-center gap-2 text-sm hover:underline"><Icon name="phone" size={16} /> {order.customerPhone}</a>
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
              <dt className="text-espresso">UPI reference</dt><dd className="font-bold tracking-wider tabular-nums">{order.upiRef ? spacedRef(order.upiRef) : 'Not sent yet'}</dd>
            </dl>
            {order.cancelReason && <Notice className="mt-4">Cancel reason: {order.cancelReason}</Notice>}
            {error && <Notice tone="error" className="mt-4">{error}</Notice>}

            <div className="mt-6 space-y-3">
              {needsCheck(order) && (
                <div className="space-y-3 border-l-2 border-saffron bg-saffron/10 p-4">
                  <p className="text-sm">
                    Open your UPI app and look for <b>{inr(order.totalAmount)}</b> with reference <b className="tracking-wider">{spacedRef(order.upiRef!)}</b>. Only confirm once you see the money.
                  </p>
                  <button type="button" disabled={busy} className="btn btn-solid w-full" onClick={() => run('admin_confirm_payment', {})}><Icon name="check" size={18} /> Payment received</button>
                  <button type="button" disabled={busy} className="btn w-full" onClick={() => { setReason('Payment not received. If you did pay, contact the store with your UPI reference.'); setCancelling(true) }}>Not received</button>
                </div>
              )}
              {next && <button type="button" disabled={busy} className="btn btn-solid w-full" onClick={() => run('admin_set_status', { p_status: next.status })}>{next.label}</button>}
              {order.orderStatus === 'PLACED' && <button type="button" disabled={busy} className="btn w-full" onClick={() => run('admin_set_status', { p_status: 'READY' })}>Skip to ready for pickup</button>}
              {canCancel && !cancelling && <button type="button" className="btn w-full border-danger text-danger hover:bg-danger hover:text-parchment" onClick={() => setCancelling(true)}>Cancel order</button>}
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
