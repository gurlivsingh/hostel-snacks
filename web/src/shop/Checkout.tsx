import { useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate } from 'react-router'
import { inr, load, rememberOrder, rpc, save, type CheckoutResponse } from '../lib'
import { Field, Icon, Notice, Spinner } from '../ui'
import { useCart, useStore } from './state'

/** Same rules as the server: 10-digit Indian mobile, optional +91 / 0 prefix. */
export function cleanPhone(input: string) {
  let d = input.replace(/\D/g, '')
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2)
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  return /^[6-9]\d{9}$/.test(d) ? d : ''
}

export default function Checkout() {
  const { data } = useStore()
  const cart = useCart()
  const navigate = useNavigate()
  const saved = load('customer.v1', { name: '', phone: '' })
  const [name, setName] = useState(saved.name)
  const [phone, setPhone] = useState(saved.phone)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  if (!data) return <Spinner />
  if (!cart.lines.length) return busy ? <Spinner label="Placing your order" /> : <Navigate to="/cart" replace />

  const blocked = !data.store.isOpen || cart.hasProblems || cart.total < data.store.minOrderValue

  async function placeOrder(e: FormEvent) {
    e.preventDefault()
    setError('')
    const digits = cleanPhone(phone)
    if (name.trim().length < 2) return setError('Please enter your name.')
    if (!digits) return setError('Please enter a valid 10-digit mobile number.')
    save('customer.v1', { name: name.trim(), phone: digits })
    setBusy(true)
    try {
      const items = cart.lines.map((l) => ({ productId: l.product.id, quantity: l.quantity }))
      const res = await rpc<CheckoutResponse>('create_order', { p_name: name.trim(), p_phone: digits, p_items: items })
      rememberOrder(res.order.orderNumber, res.phone)
      navigate(`/order/${res.order.orderNumber}`, { replace: true, state: { phone: res.phone } })
      cart.clear()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto grid max-w-5xl gap-10 px-4 pt-8 lg:grid-cols-[1fr_380px]">
      <form onSubmit={placeOrder} className="space-y-6" noValidate>
        <h1 className="display text-6xl">Checkout</h1>
        <p className="text-espresso">Just your name and number. Next you'll pay by UPI, and we'll show your pickup room once the payment is confirmed.</p>
        <Field label="Your name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={60} required />
        </Field>
        <Field label="Mobile number" hint="Used to find your order. We don't send spam.">
          <div className="flex">
            <span className="flex items-center rounded-l-xs border border-r-0 border-espresso bg-linen px-3 text-sm">+91</span>
            <input className="input rounded-l-none" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel-national" maxLength={16} placeholder="98765 43210" required />
          </div>
        </Field>

        <div className="hairline border-t pt-6">
          <p className="caption text-onyx">Payment</p>
          <p className="mt-2 text-sm text-espresso">UPI only: Google Pay, PhonePe, Paytm or any UPI app. After placing the order you'll get a QR code with the exact amount. Pay, tell us the name on your UPI account, and bring the payment screenshot when you pick up.</p>
        </div>

        {error && <Notice tone="error">{error}</Notice>}
        {!data.store.isOpen && <Notice tone="warn">The store just closed, so ordering is paused.</Notice>}
        {cart.hasProblems && <Notice tone="warn">Some items changed. <Link to="/cart" className="link font-bold">Review your cart</Link></Notice>}

        <button type="submit" disabled={busy || blocked} className="btn btn-solid h-14 w-full text-base">
          {busy ? 'Placing order…' : <>Place order · {inr(cart.total)} <Icon name="right" size={18} /></>}
        </button>
      </form>

      <aside className="h-fit bg-ivory p-6 lg:mt-24">
        <p className="caption text-onyx">Order summary</p>
        <ul className="mt-4 space-y-3 text-sm">
          {cart.lines.map((l) => (
            <li key={l.product.id} className="flex justify-between gap-4">
              <span><span className="tabular-nums">{l.quantity} ×</span> {l.product.name} <span className="text-espresso">({inr(l.product.price)})</span></span>
              <span className="font-bold tabular-nums">{inr(l.quantity * l.product.price)}</span>
            </li>
          ))}
        </ul>
        <div className="hairline mt-4 flex justify-between border-t pt-4 text-lg font-bold">
          <span>Total</span>
          <span className="tabular-nums">{inr(cart.total)}</span>
        </div>
        <Link to="/cart" className="caption mt-4 inline-flex h-10 items-center gap-2 text-onyx hover:underline"><Icon name="edit" size={14} /> Edit cart</Link>
      </aside>
    </div>
  )
}
