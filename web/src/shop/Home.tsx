import { useMemo } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { Product } from '../lib'
import { Dot, Icon, Notice, Price, ProductImage, Spinner, Stepper } from '../ui'
import { useCart, useStore } from './state'

type Sort = 'featured' | 'price-asc' | 'price-desc'

export default function Home() {
  const { data, error, reload } = useStore()
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const cat = params.get('cat') ?? 'all'
  const inStockOnly = params.get('stock') === '1'
  const sort = (params.get('sort') as Sort) ?? 'featured'
  const update = (key: string, value: string | null) =>
    setParams((p) => { if (value) p.set(key, value); else p.delete(key); return p }, { replace: true, preventScrollReset: true })

  const products = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const list = (data?.products ?? []).filter(
      (p) => (cat === 'all' || p.categoryId === cat) && (!inStockOnly || p.available > 0) && (!needle || p.name.toLowerCase().includes(needle)),
    )
    if (sort === 'price-asc') return list.sort((a, b) => a.price - b.price)
    if (sort === 'price-desc') return list.sort((a, b) => b.price - a.price)
    return list.sort((a, b) => Number(b.available > 0) - Number(a.available > 0)) // in stock first, then A–Z (server order)
  }, [data, q, cat, inStockOnly, sort])

  if (!data) return error ? <ErrorState message={error} retry={reload} /> : <Spinner label="Loading the menu" />

  const filtering = q || cat !== 'all' || inStockOnly || sort !== 'featured'
  const featured = data.products.filter((p) => p.isFeatured && p.available > 0)
  const sections = data.categories.map((c) => ({ ...c, items: products.filter((p) => p.categoryId === c.id) })).filter((s) => s.items.length)
  const counts = new Map(data.categories.map((c) => [c.id, data.products.filter((p) => p.categoryId === c.id).length]))

  return (
    <>
      <Hero />
      <Marquee words={data.categories.map((c) => c.name)} />

      <section id="menu" className="mx-auto max-w-6xl scroll-mt-16 px-4 pt-12">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <label className="relative flex-1">
            <span className="sr-only">Search snacks</span>
            <Icon name="search" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-espresso" />
            <input value={q} onChange={(e) => update('q', e.target.value)} type="search" placeholder="Search chips, Maggi, Red Bull…" className="input pl-10" enterKeyHint="search" />
          </label>
          <div className="flex gap-2">
            <button type="button" className="chip h-11 flex-1 sm:flex-none" aria-pressed={inStockOnly} onClick={() => update('stock', inStockOnly ? null : '1')}>
              In stock only
            </button>
            <label className="flex-1 sm:flex-none">
              <span className="sr-only">Sort products</span>
              <select value={sort} onChange={(e) => update('sort', e.target.value === 'featured' ? null : e.target.value)} className="input h-11 min-h-0 py-0 text-sm uppercase">
                <option value="featured">Sort: Popular</option>
                <option value="price-asc">Price: Low to high</option>
                <option value="price-desc">Price: High to low</option>
              </select>
            </label>
          </div>
        </div>

        <div className="no-scrollbar sticky top-14 z-20 -mx-4 mt-3 flex gap-2 overflow-x-auto bg-parchment px-4 py-3">
          <button type="button" className="chip" aria-pressed={cat === 'all'} onClick={() => update('cat', null)}>All</button>
          {data.categories.map((c) => (
            <button key={c.id} type="button" className="chip" aria-pressed={cat === c.id} onClick={() => update('cat', cat === c.id ? null : c.id)}>
              {c.name} <span className="opacity-60">{counts.get(c.id)}</span>
            </button>
          ))}
        </div>

        {!filtering && featured.length > 0 && (
          <div className="mt-8">
            <SectionTitle title="Tonight's picks" />
            <ProductGrid products={featured.slice(0, 8)} />
          </div>
        )}

        {filtering ? (
          <div className="mt-8">
            <p className="caption mb-4" aria-live="polite">{products.length} {products.length === 1 ? 'result' : 'results'}</p>
            {products.length ? <ProductGrid products={products} /> : <Empty query={q} />}
          </div>
        ) : (
          sections.map((s) => (
            <div key={s.id} className="mt-14">
              <SectionTitle title={s.name} count={s.items.length} />
              <ProductGrid products={s.items} />
            </div>
          ))
        )}
      </section>
    </>
  )
}

function Hero() {
  const { store } = useStore().data!
  return (
    <section className="bg-roast text-parchment">
      <div className="mx-auto max-w-6xl px-4 pt-8 pb-10 sm:pt-20 sm:pb-20">
        <p className="caption flex items-center gap-2 text-parchment/80">
          <Dot on={store.isOpen} />
          {store.isOpen ? 'Open now' : 'Closed right now'}
          {store.hostelName && <> · Pickup at {store.hostelName}</>}
        </p>
        <h1 className="display mt-6 text-[clamp(3.2rem,13vw,8.5rem)]">
          Your late&#8209;night cravings, <span className="text-saffron">sorted.</span>
        </h1>
        <p className="mt-6 max-w-md text-parchment/80">Order from your room, pay by UPI, and collect in minutes. No waiting, no change needed.</p>
        <div className="mt-8 flex flex-wrap gap-3">
          <a href="#menu" className="btn btn-light">Browse the menu <Icon name="right" size={18} /></a>
          <Link to="/track" className="btn border-transparent text-parchment hover:bg-transparent hover:text-parchment hover:underline">Track an order</Link>
        </div>
        {!store.isOpen && (
          <div className="mt-10 max-w-xl animate-fade border border-parchment/30 p-5">
            <p className="flex items-center gap-2 font-bold uppercase"><Icon name="moon" size={18} /> We're closed for now</p>
            <p className="mt-2 text-sm text-parchment/80">You can still browse the menu and prices. Ordering opens again as soon as the store is back.</p>
          </div>
        )}
      </div>
    </section>
  )
}

function Marquee({ words }: { words: string[] }) {
  const row = words.map((w) => (
    <span key={w} className="flex items-center gap-8 pr-8">
      {w} <span className="text-saffron" aria-hidden="true">✦</span>
    </span>
  ))
  return (
    <div className="hairline hidden overflow-hidden border-b bg-linen py-3 sm:block" aria-hidden="true">
      <div className="display flex w-max animate-marquee text-3xl">
        {row}
        {row}
        {row}
        {row}
      </div>
    </div>
  )
}

function SectionTitle({ title, count }: { title: string; count?: number }) {
  return (
    <div className="hairline mb-6 flex items-end justify-between border-b pb-3">
      <h2 className="display text-[clamp(2.4rem,7vw,4rem)]">{title}</h2>
      {count !== undefined && <span className="caption pb-1">{count} items</span>}
    </div>
  )
}

function ProductGrid({ products }: { products: Product[] }) {
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
      {products.map((p, i) => <ProductCard key={p.id} product={p} index={i} />)}
    </div>
  )
}

export function AddToCart({ product, full = true }: { product: Product; full?: boolean }) {
  const cart = useCart()
  const quantity = cart.quantities[product.id] ?? 0
  if (product.available === 0)
    return <button type="button" disabled className={`btn btn-sm ${full ? 'w-full' : ''}`}>Out of stock</button>
  if (quantity > 0)
    return <Stepper value={quantity} max={product.available} onChange={(n) => cart.setQuantity(product.id, n)} label={product.name} />
  return (
    <button type="button" onClick={() => cart.setQuantity(product.id, 1)} className={`btn btn-sm ${full ? 'w-full' : ''}`} aria-label={`Add ${product.name} to cart`}>
      <Icon name="plus" size={16} /> Add
    </button>
  )
}

function ProductCard({ product, index }: { product: Product; index: number }) {
  return (
    <article className="group flex animate-rise flex-col" style={{ animationDelay: `${Math.min(index, 10) * 45}ms` }}>
      <Link to={`/product/${product.id}`} className="relative block" aria-label={product.name}>
        <ProductImage product={product} />
        <StockBadge product={product} />
      </Link>
      <Link to={`/product/${product.id}`} className="mt-3 line-clamp-2 min-h-[2.6em] leading-tight decoration-1 underline-offset-2 group-hover:underline">
        {product.name}
      </Link>
      <div className="mt-1 mb-3">
        <Price price={product.price} mrp={product.mrp} />
      </div>
      <div className="mt-auto">
        <AddToCart product={product} />
      </div>
    </article>
  )
}

export function StockBadge({ product }: { product: Product }) {
  if (product.available === 0) return <span className="caption absolute top-2 left-2 bg-onyx px-2 py-1 text-parchment">Out of stock</span>
  if (product.lowStock) return <span className="caption absolute top-2 left-2 bg-saffron px-2 py-1 text-onyx">Only {product.available} left</span>
  return null
}

function Empty({ query }: { query: string }) {
  return (
    <div className="py-16 text-center">
      <p className="display text-4xl">Nothing here</p>
      <p className="mt-3 text-espresso">{query ? `No snacks match “${query}”.` : 'No products match these filters.'}</p>
      <Link to="/" className="btn mt-6">Clear filters</Link>
    </div>
  )
}

export function ErrorState({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="mx-auto max-w-md px-4 py-20 text-center">
      <Notice tone="error">{message}</Notice>
      <button type="button" className="btn mt-6" onClick={retry}><Icon name="refresh" size={18} /> Try again</button>
    </div>
  )
}
