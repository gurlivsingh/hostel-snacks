import { Link, Outlet, useLocation } from 'react-router'
import { inr } from '../lib'
import { Dot, Icon } from '../ui'
import { CartProvider, StoreProvider, useCart, useStore } from './state'

export default function ShopLayout() {
  return (
    <StoreProvider>
      <CartProvider>
        <Shell />
      </CartProvider>
    </StoreProvider>
  )
}

function Shell() {
  const { pathname } = useLocation()
  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main key={pathname} className="flex-1 animate-rise">
        <Outlet />
      </main>
      <Footer />
      <CartBar hidden={pathname === '/cart' || pathname === '/checkout'} />
    </div>
  )
}

export function Logo({ name, logoUrl }: { name: string; logoUrl: string | null }) {
  return logoUrl ? (
    <img src={logoUrl} alt="" className="h-8 w-8 object-cover" />
  ) : (
    <span className="flex h-8 w-8 items-center justify-center bg-onyx font-display text-xl text-parchment" aria-hidden="true">{name[0]}</span>
  )
}

function Header() {
  const { data } = useStore()
  const { count } = useCart()
  const store = data?.store
  return (
    <header className="hairline sticky top-0 z-30 border-b bg-parchment">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4">
        <Link to="/" className="flex min-w-0 items-center gap-2.5">
          <Logo name={store?.storeName ?? 'S'} logoUrl={store?.logoUrl ?? null} />
          <span className="truncate text-sm font-bold uppercase">{store?.storeName ?? ''}</span>
          {store && (
            <span className="caption hidden items-center gap-1.5 sm:flex">
              <Dot on={store.isOpen} /> {store.isOpen ? 'Open' : 'Closed'}
            </span>
          )}
        </Link>
        <nav className="flex items-center gap-1">
          <Link to="/track" className="flex h-10 items-center gap-2 px-3 text-sm uppercase hover:underline">
            <Icon name="receipt" size={18} /> <span className="hidden sm:inline">Track order</span>
          </Link>
          <Link to="/cart" className="relative flex h-10 items-center gap-2 px-3 text-sm uppercase hover:underline" aria-label={`Cart, ${count} items`}>
            <Icon name="bag" />
            <span className="hidden sm:inline">Cart</span>
            {count > 0 && (
              <span key={count} className="absolute top-0.5 right-0.5 flex h-5 min-w-5 animate-bump items-center justify-center rounded-full bg-saffron px-1 text-[11px] font-bold text-onyx sm:static">
                {count}
              </span>
            )}
          </Link>
        </nav>
      </div>
    </header>
  )
}

function CartBar({ hidden }: { hidden: boolean }) {
  const { count, total } = useCart()
  const show = count > 0 && !hidden
  return (
    <div
      className={`fixed inset-x-0 bottom-0 z-40 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] transition-all duration-500 ease-(--ease-soft) ${show ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-full opacity-0'}`}
      aria-hidden={!show}
    >
      <Link to="/cart" tabIndex={show ? 0 : -1} className="mx-auto flex h-14 max-w-md items-center justify-between rounded-xs bg-onyx px-5 text-parchment uppercase transition-colors hover:bg-roast">
        <span className="text-sm">
          {count} {count === 1 ? 'item' : 'items'} · <b>{inr(total)}</b>
        </span>
        <span className="flex items-center gap-2 text-sm">
          View cart <Icon name="right" size={18} />
        </span>
      </Link>
    </div>
  )
}

function Footer() {
  const { data } = useStore()
  const store = data?.store
  return (
    <footer className="mt-24 bg-roast pb-28 text-parchment">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 pt-14 sm:grid-cols-[2fr_1fr]">
        <div>
          <p className="display text-5xl">{store?.storeName}</p>
          <p className="mt-4 max-w-xs text-sm text-parchment/75">Your late-night cravings, sorted. Order here, pay by UPI, and pick up from {store?.hostelName || 'the hostel'}.</p>
        </div>
        <div className="space-y-2 text-sm">
          <p className="caption text-parchment/60">Help</p>
          <Link to="/track" className="block hover:underline">Track an order</Link>
          {store?.contactNumber && <a href={`tel:${store.contactNumber}`} className="block hover:underline">Call {store.contactNumber}</a>}
        </div>
      </div>
    </footer>
  )
}
