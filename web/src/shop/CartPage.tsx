import { Link, useNavigate } from 'react-router'
import { inr } from '../lib'
import { Icon, Notice, ProductImage, Spinner, Stepper } from '../ui'
import { useCart, useStore } from './state'

export default function CartPage() {
  const { data } = useStore()
  const cart = useCart()
  const navigate = useNavigate()
  if (!data) return <Spinner />

  if (!cart.lines.length && !cart.missing.length)
    return (
      <div className="mx-auto max-w-md px-4 py-24 text-center">
        <p className="display text-5xl">Your cart is empty</p>
        <p className="mt-3 text-espresso">Add a few things from the menu to get started.</p>
        <Link to="/" className="btn btn-solid mt-8">Browse the menu</Link>
      </div>
    )

  const belowMinimum = cart.total < data.store.minOrderValue
  const blocked = !data.store.isOpen || cart.hasProblems || belowMinimum

  return (
    <div className="mx-auto grid max-w-6xl gap-10 px-4 pt-8 lg:grid-cols-[1fr_360px]">
      <section>
        <h1 className="display text-6xl">Your cart</h1>
        {cart.hasProblems && (
          <Notice tone="warn" className="mt-6">
            Some items changed while they were in your cart.
            <button type="button" className="link ml-2 font-bold" onClick={cart.fixQuantities}>Update my cart</button>
          </Notice>
        )}
        <ul className="hairline mt-6 divide-y divide-stone border-y">
          {cart.lines.map(({ product, quantity, problem }) => (
            <li key={product.id} className="flex animate-fade gap-4 py-4">
              <Link to={`/product/${product.id}`} className="w-20 shrink-0"><ProductImage product={product} width={160} /></Link>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link to={`/product/${product.id}`} className="leading-tight hover:underline">{product.name}</Link>
                    <p className="text-sm text-espresso">{inr(product.price)} each</p>
                  </div>
                  <p className="font-bold tabular-nums">{inr(product.price * quantity)}</p>
                </div>
                {problem && <p className="text-sm font-bold text-danger">{problem}</p>}
                <div className="flex items-center gap-3">
                  {product.available > 0 && <div className="w-32"><Stepper value={quantity} max={product.available} onChange={(n) => cart.setQuantity(product.id, n)} label={product.name} /></div>}
                  <button type="button" onClick={() => cart.setQuantity(product.id, 0)} className="caption flex h-10 items-center gap-1 text-onyx hover:underline">
                    <Icon name="trash" size={16} /> Remove
                  </button>
                </div>
              </div>
            </li>
          ))}
          {cart.missing.map((id) => (
            <li key={id} className="flex items-center justify-between py-4 text-espresso">
              An item is no longer sold.
              <button type="button" onClick={() => cart.setQuantity(id, 0)} className="caption text-onyx hover:underline">Remove</button>
            </li>
          ))}
        </ul>
        <Link to="/" className="caption mt-6 inline-flex h-10 items-center gap-2 text-onyx hover:underline"><Icon name="left" size={14} /> Keep shopping</Link>
      </section>

      <aside className="h-fit lg:sticky lg:top-20">
        <div className="bg-ivory p-6">
          <p className="caption text-onyx">Summary</p>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between"><dt>Items</dt><dd className="tabular-nums">{cart.count}</dd></div>
            <div className="flex justify-between"><dt>Pickup</dt><dd>Free</dd></div>
            <div className="hairline flex justify-between border-t pt-3 text-lg font-bold"><dt>Total</dt><dd className="tabular-nums">{inr(cart.total)}</dd></div>
          </dl>
          <button type="button" disabled={blocked} onClick={() => navigate('/checkout')} className="btn btn-solid mt-6 w-full">
            Checkout <Icon name="right" size={18} />
          </button>
          <div className="mt-4 space-y-2 text-sm">
            {!data.store.isOpen && <Notice tone="warn">The store is closed, so ordering is paused right now.</Notice>}
            {belowMinimum && <Notice tone="warn">Minimum order is {inr(data.store.minOrderValue)}. Add {inr(data.store.minOrderValue - cart.total)} more.</Notice>}
          </div>
        </div>
      </aside>
    </div>
  )
}
