import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import qrcode from 'qrcode-generator'
import { api, ApiError, dateTime, getSocket, inr, recentOrders, rememberOrder, spacedRef, upiLink, type PublicOrder } from '../lib'
import { Field, Icon, Notice, Spinner } from '../ui'
import { cleanPhone } from './Checkout'

const STEPS = [
  { status: 'PLACED', label: 'Order placed', at: 'paidAt' },
  { status: 'PREPARING', label: 'Preparing', at: 'preparingAt' },
  { status: 'READY', label: 'Ready for pickup', at: 'readyAt' },
  { status: 'COMPLETED', label: 'Completed', at: 'completedAt' },
] as const

export default function OrderPage() {
  const { orderNumber = '' } = useParams()
  const state = useLocation().state as { phone?: string } | null
  const knownPhone = state?.phone ?? recentOrders().find((o) => o.orderNumber === orderNumber.toUpperCase())?.phone ?? ''
  const [phone, setPhone] = useState(knownPhone)
  const [order, setOrder] = useState<PublicOrder>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(!!knownPhone)

  const fetchOrder = useCallback(async (p: string) => {
    try {
      const o = await api<PublicOrder>('/api/orders/track', { body: { orderNumber, phone: p } })
      setOrder(o)
      setError('')
      rememberOrder(o.orderNumber, cleanPhone(p))
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setLoading(false)
    }
  }, [orderNumber])

  useEffect(() => { if (knownPhone) fetchOrder(knownPhone) }, [knownPhone, fetchOrder])

  // Live status: the server pushes every change for this order. Re-sync on reconnect and when the tab comes back.
  const live = order && !['COMPLETED', 'CANCELLED'].includes(order.orderStatus)
  useEffect(() => {
    if (!live || !phone) return
    const socket = getSocket()
    const watch = () => socket.emit('order:watch', { orderNumber, phone })
    const onStatus = (o: PublicOrder) => o.orderNumber === orderNumber.toUpperCase() && setOrder(o)
    const resync = () => { watch(); fetchOrder(phone) }
    const onVisible = () => document.visibilityState === 'visible' && fetchOrder(phone)
    watch()
    socket.on('order:status', onStatus)
    socket.io.on('reconnect', resync)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      socket.off('order:status', onStatus)
      socket.io.off('reconnect', resync)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [live, phone, orderNumber, fetchOrder])

  if (loading) return <Spinner label="Finding your order" />

  if (!order)
    return (
      <div className="mx-auto max-w-md px-4 pt-12">
        <p className="caption">Order {orderNumber.toUpperCase()}</p>
        <h1 className="display mt-3 text-5xl">Confirm it's you</h1>
        <form className="mt-8 space-y-4" onSubmit={(e) => { e.preventDefault(); setLoading(true); fetchOrder(phone) }}>
          <Field label="Mobile number used for the order">
            <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel-national" required />
          </Field>
          {error && <Notice tone="error">{error}</Notice>}
          <button className="btn btn-solid w-full">Show my order</button>
        </form>
      </div>
    )

  const step = STEPS.findIndex((s) => s.status === order.orderStatus)
  const firstName = order.customerName.split(' ')[0]

  return (
    <div className="mx-auto max-w-3xl px-4 pt-8">
      <CopyId id={order.orderNumber} />
      <Headline order={order} firstName={firstName} />
      {order.payTo && <PayPanel order={order} phone={cleanPhone(phone)} onUpdate={setOrder} />}

      {order.pickup && order.orderStatus !== 'COMPLETED' && (
        <section className="mt-8 animate-rise bg-roast p-6 text-parchment sm:p-8">
          <p className="caption flex items-center gap-2 text-parchment/70"><Icon name="pin" size={16} /> Pick up from</p>
          <p className="display mt-4 text-[clamp(3.5rem,16vw,7rem)]">Room {order.pickup.roomNumber}</p>
          {order.pickup.hostelName && <p className="mt-2 text-lg">{order.pickup.hostelName}</p>}
          {order.pickup.instructions && <p className="mt-4 max-w-lg text-sm whitespace-pre-line text-parchment/80">{order.pickup.instructions}</p>}
          {order.pickup.contactNumber && (
            <a href={`tel:${order.pickup.contactNumber}`} className="btn btn-light btn-sm mt-6"><Icon name="phone" size={16} /> Call {order.pickup.contactNumber}</a>
          )}
        </section>
      )}

      {step >= 0 && (
        <ol className="mt-10 space-y-0" aria-label="Order progress">
          {STEPS.map((s, i) => {
            const done = i <= step
            const at = order[s.at]
            return (
              <li key={s.status} className="relative flex gap-4 pb-8 last:pb-0">
                {i < STEPS.length - 1 && (
                  <span className="absolute top-6 left-[11px] h-full w-px bg-stone" aria-hidden="true">
                    <span className="block w-px bg-onyx transition-all duration-700 ease-(--ease-soft)" style={{ height: i < step ? '100%' : '0%' }} />
                  </span>
                )}
                <span className={`relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-colors duration-500 ${done ? 'border-onyx bg-onyx text-parchment' : 'border-espresso bg-parchment'} ${i === step && i < 3 ? 'ring-4 ring-saffron/40' : ''}`}>
                  {done && <Icon name="check" size={14} />}
                </span>
                <div className={done ? '' : 'text-espresso'}>
                  <p className="font-bold uppercase">{s.label}</p>
                  <p className="text-sm text-espresso">{at ? dateTime(at) : i === step + 1 ? 'Up next' : ''}</p>
                </div>
              </li>
            )
          })}
        </ol>
      )}

      <section className="hairline mt-10 border-t pt-6">
        <p className="caption text-onyx">Items</p>
        <ul className="mt-3 space-y-2 text-sm">
          {order.items.map((i) => (
            <li key={i.name} className="flex justify-between gap-4">
              <span><span className="tabular-nums">{i.quantity} ×</span> {i.name} <span className="text-espresso">({inr(i.unitPrice)})</span></span>
              <span className="tabular-nums">{inr(i.subtotal)}</span>
            </li>
          ))}
        </ul>
        <div className="hairline mt-4 flex justify-between border-t pt-4 text-lg font-bold">
          <span>Total</span>
          <span className="tabular-nums">{inr(order.totalAmount)}</span>
        </div>
        <p className="mt-2 text-sm text-espresso">
          Payment: <b className="text-onyx">{order.paidAt ? 'Received' : order.upiRef ? 'Being checked' : 'Not paid yet'}</b>
          {order.paidAt && <> · {dateTime(order.paidAt)}</>}
          {order.upiRef && <> · UPI ref {spacedRef(order.upiRef)}</>} · Placed by {order.customerName}
        </p>
      </section>

      <div className="mt-10 flex flex-wrap gap-3">
        <Link to="/" className="btn">Back to menu</Link>
        <Link to="/track" className="btn border-transparent hover:bg-transparent hover:text-onyx hover:underline">Track another order</Link>
      </div>
    </div>
  )
}

function Headline({ order, firstName }: { order: PublicOrder; firstName: string }) {
  const big = (text: string) => <h1 className="display mt-3 text-[clamp(3rem,11vw,5.5rem)]">{text}</h1>
  switch (order.orderStatus) {
    case 'PENDING_PAYMENT':
      return big(order.upiRef ? 'Checking your payment' : `Pay ${inr(order.totalAmount)}`)
    case 'CANCELLED':
      return (
        <>
          {big('Order cancelled')}
          {order.cancelReason && <p className="mt-4">{order.cancelReason}</p>}
          {order.upiRef && <Notice tone="warn" className="mt-4">If your payment went through, the owner will send the money back to you by UPI.</Notice>}
        </>
      )
    case 'COMPLETED':
      return big(`Enjoy, ${firstName}!`)
    case 'READY':
      return big('Ready for pickup!')
    default:
      return big(`Thanks, ${firstName}!`)
  }
}

/** QR for a UPI link, drawn as SVG. Pure black on white on purpose: scanners need the contrast. */
function QrCode({ text, label }: { text: string; label: string }) {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const n = qr.getModuleCount()
  let d = ''
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c},${r}h1v1h-1z`
  return (
    <svg viewBox={`-3 -3 ${n + 6} ${n + 6}`} role="img" aria-label={label} shapeRendering="crispEdges" className="aspect-square w-full max-w-60">
      <rect x={-3} y={-3} width={n + 6} height={n + 6} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  )
}

function PayPanel({ order, phone, onUpdate }: { order: PublicOrder; phone: string; onUpdate: (o: PublicOrder) => void }) {
  const [ref, setRef] = useState('')
  const [editing, setEditing] = useState(!order.upiRef)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const link = upiLink(order.payTo!, order.totalAmount, order.orderNumber)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const digits = ref.replace(/\s/g, '')
    if (!/^\d{12}$/.test(digits)) return setError('The UPI reference number has exactly 12 digits. Check it in your payment app.')
    setBusy(true)
    setError('')
    try {
      onUpdate(await api<PublicOrder>('/api/orders/payment', { body: { orderNumber: order.orderNumber, phone, upiRef: digits } }))
      setEditing(false)
      setRef('')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!editing && order.upiRef)
    return (
      <section className="mt-6 animate-rise space-y-4">
        <Notice tone="warn">
          We got your UPI reference <b className="tracking-wider">{spacedRef(order.upiRef)}</b>. The owner is checking it in their UPI app. This page updates on its own as soon as it's confirmed.
        </Notice>
        <button type="button" className="link text-sm" onClick={() => setEditing(true)}>Typed the wrong number? Change it</button>
      </section>
    )

  return (
    <section className="mt-8 animate-rise bg-ivory p-6 sm:p-8">
      <p className="caption text-onyx">Step 1 · Pay {inr(order.totalAmount)} by UPI</p>
      <div className="mt-5 grid items-start gap-6 sm:grid-cols-[minmax(0,240px)_1fr]">
        <div className="mx-auto w-full max-w-60">
          <QrCode text={link} label={`UPI QR code to pay ${inr(order.totalAmount)}`} />
          <p className="mt-2 text-center text-xs text-espresso">Scan with any UPI app</p>
        </div>
        <div className="space-y-4">
          <a href={link} className="btn btn-solid h-14 w-full text-base">Pay {inr(order.totalAmount)} in UPI app <Icon name="right" size={18} /></a>
          <p className="text-sm text-espresso">On a phone, tap the button. On a laptop, scan the QR with your phone. If the app doesn't open, pay this UPI ID by hand:</p>
          <dl className="hairline divide-y divide-stone border-y text-sm">
            <CopyRow label="UPI ID" value={order.payTo!.upiId} />
            <CopyRow label="Amount" value={String(order.totalAmount)} shown={inr(order.totalAmount)} />
            <CopyRow label="Note" value={`Order ${order.orderNumber}`} />
          </dl>
        </div>
      </div>

      <form onSubmit={submit} className="hairline mt-8 space-y-4 border-t pt-6" noValidate>
        <p className="caption text-onyx">Step 2 · Send us the payment reference</p>
        <p className="text-sm text-espresso">
          After paying, open the payment in your UPI app and copy the <b className="text-onyx">12-digit UPI reference number</b>. Apps call it "UPI Ref No.", "UTR" or "UPI transaction ID".
        </p>
        <Field label="UPI reference number">
          <input className="input tracking-wider tabular-nums" value={ref} onChange={(e) => setRef(e.target.value)} inputMode="numeric" autoComplete="off" maxLength={20} placeholder="1234 5678 9012" required />
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        <button className="btn btn-solid w-full" disabled={busy}>{busy ? 'Sending…' : "I've paid, send reference"}</button>
      </form>
    </section>
  )
}

function CopyRow({ label, value, shown = value }: { label: string; value: string; shown?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <dt className="text-espresso">{label}</dt>
      <dd className="flex min-w-0 items-center gap-2">
        <span className="truncate font-bold">{shown}</span>
        <button
          type="button"
          aria-label={`Copy ${label}`}
          className="flex h-9 w-9 shrink-0 items-center justify-center text-onyx hover:text-saffron"
          onClick={() => navigator.clipboard?.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }, () => {})}
        >
          <Icon name={copied ? 'check' : 'copy'} size={16} />
        </button>
      </dd>
    </div>
  )
}

function CopyId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="caption flex h-9 items-center gap-2 text-onyx hover:underline"
      onClick={() => navigator.clipboard?.writeText(id).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }, () => {})}
    >
      Order ID <b className="text-base tracking-wider">{id}</b> <Icon name={copied ? 'check' : 'copy'} size={14} />
      <span aria-live="polite" className="sr-only">{copied ? 'Copied' : ''}</span>
    </button>
  )
}

export function TrackPage() {
  const navigate = useNavigate()
  const [orderNumber, setOrderNumber] = useState('')
  const [phone, setPhone] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const recent = recentOrders()

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const order = await api<PublicOrder>('/api/orders/track', { body: { orderNumber, phone } })
      rememberOrder(order.orderNumber, cleanPhone(phone))
      navigate(`/order/${order.orderNumber}`, { state: { phone: cleanPhone(phone) } })
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto grid max-w-4xl gap-12 px-4 pt-10 md:grid-cols-2">
      <form onSubmit={submit} className="space-y-5">
        <h1 className="display text-6xl">Track your order</h1>
        <p className="text-espresso">Enter the order ID from your confirmation and the mobile number you ordered with.</p>
        <Field label="Order ID">
          <input className="input uppercase" value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} placeholder="SN7K3P9Q" autoCapitalize="characters" required />
        </Field>
        <Field label="Mobile number">
          <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel-national" required />
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        <button className="btn btn-solid w-full" disabled={busy}>{busy ? 'Looking…' : 'Track order'}</button>
      </form>
      {recent.length > 0 && (
        <section>
          <p className="caption text-onyx">Recent orders on this device</p>
          <ul className="hairline mt-3 divide-y divide-stone border-y">
            {recent.map((o) => (
              <li key={o.orderNumber}>
                <Link to={`/order/${o.orderNumber}`} state={{ phone: o.phone }} className="flex h-14 items-center justify-between gap-3 hover:underline">
                  <span className="font-bold tracking-wider">{o.orderNumber}</span>
                  <span className="flex items-center gap-2 text-sm text-espresso">{dateTime(o.createdAt)} <Icon name="right" size={16} /></span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
