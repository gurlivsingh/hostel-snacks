import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Navigate, NavLink, Route, Routes, useNavigate } from 'react-router'
import { inr, load, rpc, save, supabase, type OrderStatus } from '../lib'
import { Field, Icon, Notice, Spinner, type IconName } from '../ui'
import Analytics from './Analytics'
import Dashboard from './Dashboard'
import Orders from './Orders'
import Products from './Products'
import Settings from './Settings'

export type AdminOrder = {
  id: string; orderNumber: string; customerName: string; customerPhone: string; totalAmount: number
  orderStatus: OrderStatus; upiRef: string | null; createdAt: string; paymentSubmittedAt: string | null; paidAt: string | null
  preparingAt: string | null; readyAt: string | null; completedAt: string | null; cancelledAt: string | null; cancelReason: string | null
  acceptedAt: string | null; source: 'ONLINE' | 'OFFLINE'
  items: { id: string; productNameSnapshot: string; unitPriceSnapshot: number; quantity: number; subtotal: number }[]
}

/** Pages subscribe to this to refresh when orders arrive or change. */
const LiveContext = createContext<{ version: number }>({ version: 0 })
export const useLiveVersion = () => useContext(LiveContext).version

const NAV: { to: string; label: string; icon: IconName }[] = [
  { to: '/admin', label: 'Stock', icon: 'layers' },
  { to: '/admin/orders', label: 'Orders', icon: 'receipt' },
  { to: '/admin/products', label: 'Products', icon: 'box' },
  { to: '/admin/analytics', label: 'Analytics', icon: 'chart' },
  { to: '/admin/settings', label: 'Settings', icon: 'sliders' },
]

export default function AdminApp() {
  const [user, setUser] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    rpc<string>('admin_me').then(setUser, () => setUser(null)) // the saved sign-in, if any, is checked by the database
    const onLoggedOut = () => setUser(null)
    window.addEventListener('admin:logged-out', onLoggedOut)
    return () => window.removeEventListener('admin:logged-out', onLoggedOut)
  }, [])
  useEffect(() => { document.title = 'Store admin' }, [])

  if (user === undefined) return <Spinner />
  if (user === null) return <Login onDone={setUser} />
  return <Shell user={user} onLogout={() => setUser(null)} />
}

function Login({ onDone }: { onDone: (u: string) => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
      if (signInError) throw new Error(signInError.code === 'invalid_credentials' ? 'Wrong email or password.' : signInError.message)
      const me = await rpc<string>('admin_me').catch(async () => {
        await supabase.auth.signOut()
        throw new Error('This account is not the store owner.')
      })
      onDone(me)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }
  return (
    <div className="flex min-h-dvh items-center justify-center bg-roast px-4">
      <form onSubmit={submit} className="w-full max-w-sm animate-rise space-y-5 bg-parchment p-8">
        <p className="caption">Store admin</p>
        <h1 className="display text-5xl">Sign in</h1>
        <Field label="Email"><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required /></Field>
        <Field label="Password"><input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></Field>
        {error && <Notice tone="error">{error}</Notice>}
        <button className="btn btn-solid w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </div>
  )
}

type Toast = { id: number; order: AdminOrder }

/** A short two-note chime made with Web Audio, so no sound file is needed. */
function chime(ctx: AudioContext) {
  const now = ctx.currentTime
  for (const [i, freq] of [880, 1320].entries()) {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0.0001, now + i * 0.18)
    gain.gain.exponentialRampToValueAtTime(0.3, now + i * 0.18 + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.18 + 0.5)
    osc.connect(gain).connect(ctx.destination)
    osc.start(now + i * 0.18)
    osc.stop(now + i * 0.18 + 0.55)
  }
}

function Shell({ user, onLogout }: { user: string; onLogout: () => void }) {
  const navigate = useNavigate()
  const [version, setVersion] = useState(0)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [sound, setSound] = useState(() => load('admin.sound', true))
  const [connected, setConnected] = useState(true)
  const audio = useRef<AudioContext | null>(null)
  const soundRef = useRef(sound)
  soundRef.current = sound

  // Browsers only allow audio after a user gesture, so unlock it on the first tap.
  useEffect(() => {
    const unlock = () => {
      audio.current ??= new AudioContext(); audio.current.resume()
      if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission() // pop-up alerts when this tab is in the background
    }
    window.addEventListener('pointerdown', unlock, { once: true })
    return () => window.removeEventListener('pointerdown', unlock)
  }, [])

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), [])

  useEffect(() => {
    // Live updates from Supabase. The database only sends order rows to the signed-in owner.
    const toasted = new Set<string>()
    const bump = () => setVersion((v) => v + 1)
    const channel = supabase
      .channel(`admin-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'Order' }, async (payload) => {
        bump()
        // Alert once per order when the customer presses "I've paid" (that places it).
        const row = payload.new as Partial<AdminOrder>
        if (row.orderStatus !== 'PLACED' || !row.upiRef || !row.id || toasted.has(row.id)) return
        toasted.add(row.id)
        const order = await rpc<AdminOrder>('admin_order', { p_id: row.id }).catch(() => null)
        if (!order) return
        const id = Date.now() + Math.random()
        setToasts((t) => [{ id, order }, ...t.filter((x) => x.order.id !== order.id)].slice(0, 4))
        setTimeout(() => dismiss(id), 15_000)
        if (soundRef.current && audio.current) chime(audio.current)
        // shortcut: plain browser notification, shown only while the admin page is open in some tab (no push server); Android Chrome needs a service worker, so it falls back to the in-page alert.
        try {
          if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
            const n = new Notification(`New paid order ${order.orderNumber} · ${inr(order.totalAmount)}`, { body: `${order.customerName}: ${order.items.map((i) => `${i.quantity}× ${i.productNameSnapshot}`).join(', ')}`, tag: order.id })
            n.onclick = () => { window.focus(); navigate(`/admin/orders?open=${order.id}`); n.close() }
          }
        } catch { /* not supported here */ }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'Product' }, bump)
      .subscribe((status) => {
        setConnected(status === 'SUBSCRIBED')
        if (status === 'SUBSCRIBED') bump() // catch up on anything missed while disconnected
      })
    return () => { supabase.removeChannel(channel) }
  }, [dismiss, navigate])

  async function logout() {
    await supabase.auth.signOut().catch(() => {})
    onLogout()
  }

  const toggleSound = () => {
    setSound(!sound)
    save('admin.sound', !sound)
    audio.current ??= new AudioContext()
    if (!sound) chime(audio.current)
  }

  return (
    <LiveContext.Provider value={{ version }}>
      <div className="min-h-dvh lg:grid lg:grid-cols-[232px_1fr]">
        <aside className="sticky top-0 z-30 bg-roast text-parchment lg:h-dvh">
          <div className="flex h-14 items-center justify-between px-4 lg:h-auto lg:flex-col lg:items-start lg:gap-1 lg:py-6">
            <p className="display text-3xl">Admin</p>
            <p className="caption hidden text-parchment/60 lg:block">Signed in as {user}</p>
            <div className="flex items-center gap-1 lg:hidden">
              <SoundButton on={sound} toggle={toggleSound} />
              <button type="button" onClick={logout} className="flex h-10 w-10 items-center justify-center" aria-label="Log out"><Icon name="logout" /></button>
            </div>
          </div>
          <nav className="no-scrollbar flex gap-1 overflow-x-auto px-2 pb-2 lg:flex-col lg:px-3" aria-label="Admin">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.to === '/admin'}
                className={({ isActive }) =>
                  `flex h-10 shrink-0 items-center gap-3 rounded-xs px-3 text-sm uppercase transition-colors duration-300 ${isActive ? 'bg-parchment text-onyx' : 'text-parchment/80 hover:bg-parchment/10 hover:text-parchment'}`
                }
              >
                <Icon name={n.icon} size={18} /> {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="hidden space-y-1 px-3 pt-6 lg:block">
            <SoundButton on={sound} toggle={toggleSound} withLabel />
            <button type="button" onClick={() => navigate('/')} className="flex h-10 w-full items-center gap-3 px-3 text-sm text-parchment/80 uppercase hover:text-parchment"><Icon name="bag" size={18} /> View store</button>
            <button type="button" onClick={logout} className="flex h-10 w-full items-center gap-3 px-3 text-sm text-parchment/80 uppercase hover:text-parchment"><Icon name="logout" size={18} /> Log out</button>
          </div>
        </aside>

        <main className="min-w-0 px-4 pt-6 pb-20 lg:px-10 lg:pt-10">
          {!connected && <Notice tone="warn" className="mb-6">Live updates paused: reconnecting… New orders will still appear when you refresh.</Notice>}
          <Routes>
            <Route index element={<Dashboard />} />
            <Route path="orders" element={<Orders />} />
            <Route path="products" element={<Products />} />
            <Route path="inventory" element={<Navigate to="/admin" replace />} />
            <Route path="analytics" element={<Analytics />} />
            <Route path="settings" element={<Settings />} />
          </Routes>
        </main>
      </div>

      <div className="fixed top-3 right-3 z-50 flex w-[min(360px,calc(100vw-24px))] flex-col gap-2" aria-live="assertive">
        {toasts.map(({ id, order }) => (
          <div key={id} className="animate-slide bg-onyx p-4 text-parchment">
            <div className="flex items-start justify-between gap-3">
              <p className="caption flex items-center gap-2 text-saffron"><Icon name="bell" size={16} /> New paid order</p>
              <button type="button" onClick={() => dismiss(id)} aria-label="Dismiss" className="-m-1 p-1"><Icon name="x" size={16} /></button>
            </div>
            <p className="mt-2 text-lg font-bold tracking-wider">{order.orderNumber} · {inr(order.totalAmount)}</p>
            <p className="text-sm text-parchment/80">{order.customerName}{order.upiRef && <> · paid as <b>{order.upiRef}</b></>}</p>
            <p className="mt-1 text-sm text-parchment/80">{order.items.map((i) => `${i.quantity}× ${i.productNameSnapshot}`).join(', ')}</p>
            <button type="button" onClick={() => { dismiss(id); navigate(`/admin/orders?open=${order.id}`) }} className="btn btn-light btn-sm mt-3">Open order</button>
          </div>
        ))}
      </div>
    </LiveContext.Provider>
  )
}

function SoundButton({ on, toggle, withLabel = false }: { on: boolean; toggle: () => void; withLabel?: boolean }) {
  return (
    <button type="button" onClick={toggle} aria-pressed={on} className={`flex h-10 items-center gap-3 text-sm text-parchment/80 uppercase hover:text-parchment ${withLabel ? 'w-full px-3' : 'w-10 justify-center'}`} aria-label={withLabel ? undefined : `Order sound ${on ? 'on' : 'off'}`}>
      <Icon name={on ? 'bell' : 'bellOff'} size={18} /> {withLabel && `Sound ${on ? 'on' : 'off'}`}
    </button>
  )
}

/** Small shared pieces for admin pages. */
export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <h1 className="display text-[clamp(2.8rem,7vw,4.5rem)]">{title}</h1>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}

export function StatusBadge({ status, upiRef }: { status: OrderStatus; upiRef?: string | null }) {
  const key = status === 'PENDING_PAYMENT' && upiRef ? 'CHECK' : status
  const style: Record<string, string> = {
    CHECK: 'bg-saffron text-onyx', PENDING_PAYMENT: 'text-espresso border border-stone', PLACED: 'bg-onyx text-parchment', PREPARING: 'border border-onyx',
    READY: 'border-2 border-onyx', COMPLETED: 'text-ok border border-ok', CANCELLED: 'text-danger border border-danger',
  }
  const label: Record<string, string> = {
    CHECK: 'Check payment', PENDING_PAYMENT: 'Not paid', PLACED: 'Paid · to accept', PREPARING: 'Preparing', READY: 'Ready', COMPLETED: 'Completed', CANCELLED: 'Cancelled',
  }
  return <span className={`inline-flex h-6 items-center rounded-xs px-2 text-[11px] font-bold whitespace-nowrap uppercase ${style[key]}`}>{label[key]}</span>
}
