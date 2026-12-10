import { Link, useNavigate, useParams } from 'react-router'
import { Icon, Price, ProductImage, Spinner } from '../ui'
import { AddToCart, StockBadge } from './Home'
import { useCart, useStore } from './state'

export default function ProductPage() {
  const { id } = useParams()
  const { data } = useStore()
  const cart = useCart()
  const navigate = useNavigate()
  if (!data) return <Spinner />
  const product = data.products.find((p) => p.id === id)
  if (!product)
    return (
      <div className="mx-auto max-w-md px-4 py-24 text-center">
        <p className="display text-4xl">Not available</p>
        <p className="mt-3 text-espresso">This product isn't on the menu right now.</p>
        <Link to="/" className="btn mt-6">Back to menu</Link>
      </div>
    )
  const category = data.categories.find((c) => c.id === product.categoryId)
  const inCart = cart.quantities[product.id] ?? 0

  return (
    <div className="mx-auto max-w-6xl px-4 pt-6">
      <button type="button" onClick={() => (history.length > 1 ? navigate(-1) : navigate('/'))} className="caption flex h-10 items-center gap-2 text-onyx hover:underline">
        <Icon name="left" size={16} /> Back
      </button>
      <div className="mt-2 grid gap-8 md:grid-cols-2 md:gap-14">
        <div className="relative animate-fade">
          <ProductImage product={product} width={900} />
          <StockBadge product={product} />
        </div>
        <div className="flex flex-col md:py-6">
          {category && <Link to={`/?cat=${category.id}`} className="caption hover:underline">{category.name}</Link>}
          <h1 className="display mt-3 text-[clamp(2.8rem,8vw,5rem)]">{product.name}</h1>
          <div className="mt-6"><Price price={product.price} mrp={product.mrp} large /></div>
          <p className="mt-2 text-sm text-espresso">
            {product.available === 0 ? 'Out of stock right now.' : product.lowStock ? `Hurry, only ${product.available} left.` : 'In stock.'}
          </p>
          {product.description && <p className="hairline mt-6 border-t pt-6 leading-relaxed whitespace-pre-line">{product.description}</p>}
          <div className="mt-8 max-w-xs"><AddToCart product={product} /></div>
          {inCart > 0 && (
            <Link to="/cart" className="caption mt-4 flex items-center gap-2 text-onyx hover:underline">
              {inCart} in your cart · View cart <Icon name="right" size={14} />
            </Link>
          )}
          {!data.store.isOpen && <p className="mt-6 text-sm text-espresso">The store is closed, so ordering is paused. You can still add this to your cart.</p>}
        </div>
      </div>
    </div>
  )
}
