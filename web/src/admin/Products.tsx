import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { inr, rpc, supabase } from '../lib'
import { Field, Icon, Notice, ProductImage, Spinner } from '../ui'
import { PageTitle } from './AdminApp'

export type AdminProduct = {
  id: string; name: string; description: string; price: number; mrp: number | null; stock: number; cost: number | null
  lowStockThreshold: number | null; threshold: number; lowStock: boolean; imageUrl: string | null; isActive: boolean; isFeatured: boolean
  categoryId: string; category: { name: string }; _count: { orderItems: number }
}
export type AdminCategory = { id: string; name: string; sortOrder: number; _count: { products: number } }

export default function Products() {
  const [products, setProducts] = useState<AdminProduct[]>()
  const [categories, setCategories] = useState<AdminCategory[]>([])
  const [editing, setEditing] = useState<AdminProduct | 'new' | null>(null)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [error, setError] = useState('')
  const refresh = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([rpc<AdminProduct[]>('admin_products'), rpc<AdminCategory[]>('admin_categories')])
      setProducts(p)
      setCategories(c)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  useEffect(() => { refresh() }, [refresh])

  async function remove(p: AdminProduct) {
    if (!confirm(`Delete "${p.name}" permanently?`)) return
    setError('')
    try {
      await rpc('admin_delete_product', { p_id: p.id })
      await refresh()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const shown = (products ?? []).filter((p) => (!category || p.categoryId === category) && p.name.toLowerCase().includes(query.trim().toLowerCase()))

  return (
    <div className="animate-rise">
      <PageTitle title="Products">
        <button type="button" className="btn btn-solid" onClick={() => setEditing('new')}><Icon name="plus" size={18} /> Add product</button>
      </PageTitle>

      <CategoryManager categories={categories} onChange={refresh} />

      <div className="mt-6 grid gap-3 sm:grid-cols-[1fr_220px]">
        <label className="relative">
          <span className="sr-only">Search products</span>
          <Icon name="search" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-espresso" />
          <input className="input pl-10" type="search" placeholder="Search products" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <select className="input" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
          <option value="">All categories</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      {error && <Notice tone="error" className="mt-4">{error}</Notice>}

      {!products ? <Spinner /> : (
        <ul className="hairline mt-6 divide-y divide-stone border-y">
          {shown.length === 0 && <li className="py-10 text-center text-espresso">No products found.</li>}
          {shown.map((p) => (
            <li key={p.id} className={`flex items-center gap-4 py-3 ${p.isActive ? '' : 'opacity-60'}`}>
              <div className="w-14 shrink-0"><ProductImage product={p} width={120} /></div>
              <div className="min-w-0 flex-1">
                <p className="truncate font-bold">{p.name}</p>
                <p className="text-sm text-espresso">
                  {p.category.name} · {inr(p.price)}{p.mrp ? ` (MRP ${inr(p.mrp)})` : ''}{p.cost != null ? ` · cost ${inr(p.cost)}` : ''} · Stock <b className={p.stock === 0 ? 'text-danger' : 'text-onyx'}>{p.stock}</b>
                </p>
                <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] font-bold uppercase">
                  {!p.isActive && <span className="border border-espresso px-1.5">Hidden</span>}
                  {p.isFeatured && <span className="bg-saffron px-1.5">Featured</span>}
                  {p.lowStock && <span className="border border-saffron px-1.5">Low stock</span>}
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setEditing(p)}><Icon name="edit" size={16} /><span className="hidden sm:inline">Edit</span></button>
              <button type="button" className="btn btn-sm border-transparent hover:border-danger hover:bg-danger" onClick={() => remove(p)} aria-label={`Delete ${p.name}`}><Icon name="trash" size={16} /></button>
            </li>
          ))}
        </ul>
      )}

      {editing && <ProductForm product={editing === 'new' ? null : editing} categories={categories} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh() }} />}
    </div>
  )
}

function CategoryManager({ categories, onChange }: { categories: AdminCategory[]; onChange: () => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const call = async (fn: string, args: Record<string, unknown>) => {
    setError('')
    try {
      await rpc(fn, args)
      onChange()
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    }
  }
  return (
    <details className="hairline border">
      <summary className="flex h-12 cursor-pointer items-center justify-between px-4 text-sm uppercase">Categories ({categories.length}) <Icon name="sliders" size={18} /></summary>
      <div className="space-y-2 px-4 pb-4">
        {categories.map((c, i) => (
          <div key={c.id} className="flex items-center gap-2">
            <input className="input" defaultValue={c.name} aria-label="Category name" onBlur={(e) => e.target.value.trim() !== c.name && call('admin_save_category', { p_id: c.id, p_name: e.target.value, p_sort_order: c.sortOrder })} />
            <button type="button" className="btn btn-sm" disabled={i === 0} aria-label={`Move ${c.name} up`} onClick={async () => { const above = categories[i - 1]; if (await call('admin_save_category', { p_id: above.id, p_name: above.name, p_sort_order: i })) await call('admin_save_category', { p_id: c.id, p_name: c.name, p_sort_order: i - 1 }) }}>↑</button>
            <span className="w-16 text-center text-xs text-espresso">{c._count.products} items</span>
            <button type="button" className="btn btn-sm" aria-label={`Delete ${c.name}`} onClick={() => confirm(`Delete category "${c.name}"?`) && call('admin_delete_category', { p_id: c.id })}><Icon name="trash" size={16} /></button>
          </div>
        ))}
        <form className="flex gap-2 pt-2" onSubmit={async (e) => { e.preventDefault(); if (await call('admin_save_category', { p_id: null, p_name: name, p_sort_order: categories.length })) setName('') }}>
          <input className="input" placeholder="New category name" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn btn-solid" disabled={!name.trim()}>Add</button>
        </form>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </details>
  )
}

/** Shrinks a photo to at most 1000px in the browser, so phone photos stay small and the menu loads fast. */
async function shrink(file: File) {
  const img = await createImageBitmap(file).catch(() => { throw new Error('Could not read that image. Try a JPG or PNG.') })
  const scale = Math.min(1, 1000 / Math.max(img.width, img.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(img.width * scale)
  canvas.height = Math.round(img.height * scale)
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
  // WebP where the browser can make it; Safari falls back to PNG.
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read that image.'))), 'image/webp', 0.85))
}

export function ImageInput({ value, onChange }: { value: string; onChange: (url: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function upload(file?: File) {
    if (!file) return
    if (file.size > 25 * 1024 * 1024) return setError('Image is too large (max 25 MB).')
    setBusy(true)
    setError('')
    try {
      const blob = await shrink(file)
      const path = `${crypto.randomUUID()}.${blob.type.split('/')[1]}`
      const bucket = supabase.storage.from('product-images')
      const { error: uploadError } = await bucket.upload(path, blob, { contentType: blob.type })
      if (uploadError) throw new Error(`Upload failed: ${uploadError.message}`)
      onChange(bucket.getPublicUrl(path).data.publicUrl)
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input className="input" placeholder="https://… image link" value={value} onChange={(e) => onChange(e.target.value)} />
        <label className={`btn shrink-0 ${busy ? 'opacity-50' : ''}`}>
          <Icon name="upload" size={16} /> {busy ? 'Uploading…' : 'Upload'}
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} />
        </label>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  )
}

const numberOrNull = (s: string) => (s.trim() === '' ? null : Number(s))

function ProductForm({ product, categories, onClose, onSaved }: { product: AdminProduct | null; categories: AdminCategory[]; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: product?.name ?? '',
    description: product?.description ?? '',
    categoryId: product?.categoryId ?? categories[0]?.id ?? '',
    price: String(product?.price ?? ''),
    mrp: product?.mrp == null ? '' : String(product.mrp),
    cost: product?.cost == null ? '' : String(product.cost),
    stock: String(product?.stock ?? 0),
    lowStockThreshold: product?.lowStockThreshold == null ? '' : String(product.lowStockThreshold),
    imageUrl: product?.imageUrl ?? '',
    isActive: product?.isActive ?? true,
    isFeatured: product?.isFeatured ?? false,
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const body = {
      name: form.name, description: form.description, categoryId: form.categoryId, imageUrl: form.imageUrl.trim(),
      price: Number(form.price), mrp: numberOrNull(form.mrp), cost: form.cost.trim(), lowStockThreshold: numberOrNull(form.lowStockThreshold),
      isActive: form.isActive, isFeatured: form.isFeatured, stock: Number(form.stock),
      ...(product ? { expectedStock: product.stock } : {}),
    }
    try {
      await rpc('admin_save_product', { p_id: product?.id ?? null, p: body })
      onSaved()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-modal="true" aria-label={product ? 'Edit product' : 'Add product'}>
      <button type="button" className="absolute inset-0 animate-fade bg-roast/60" onClick={onClose} aria-label="Close" />
      <form onSubmit={submit} className="relative h-full w-full max-w-lg animate-slide space-y-4 overflow-y-auto bg-parchment p-6">
        <button type="button" onClick={onClose} className="absolute top-4 right-4 flex h-10 w-10 items-center justify-center" aria-label="Close"><Icon name="x" /></button>
        <h2 className="display text-5xl">{product ? 'Edit product' : 'New product'}</h2>
        <Field label="Name"><input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} required maxLength={80} /></Field>
        <Field label="Category">
          <select className="input" value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)} required>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Selling price (₹)"><input className="input" type="number" min={1} step={1} inputMode="numeric" value={form.price} onChange={(e) => set('price', e.target.value)} required /></Field>
          <Field label="MRP (₹)" hint="Optional"><input className="input" type="number" min={1} step={1} inputMode="numeric" value={form.mrp} onChange={(e) => set('mrp', e.target.value)} /></Field>
          <Field label="Cost price (₹ per item)" hint="What you paid. Only you see it; used for profit">
            <input className="input" type="number" min={0} step={0.01} inputMode="decimal" value={form.cost} onChange={(e) => set('cost', e.target.value)} />
          </Field>
          <Field label="Profit per item">
            <p className="flex h-12 items-center text-lg font-bold tabular-nums">{form.cost.trim() && form.price ? inr(Math.round((Number(form.price) - Number(form.cost)) * 100) / 100) : '–'}</p>
          </Field>
          <Field label={product ? 'Stock on hand' : 'Opening stock'}>
            <input className="input" type="number" min={0} step={1} inputMode="numeric" value={form.stock} onChange={(e) => set('stock', e.target.value)} required />
          </Field>
          <Field label="Low-stock alert at" hint="Blank = store default"><input className="input" type="number" min={0} step={1} inputMode="numeric" value={form.lowStockThreshold} onChange={(e) => set('lowStockThreshold', e.target.value)} /></Field>
        </div>
        <Field label="Photo">
          <ImageInput value={form.imageUrl} onChange={(url) => set('imageUrl', url)} />
        </Field>
        {form.imageUrl && <div className="w-32"><ProductImage product={{ name: form.name, imageUrl: form.imageUrl }} width={240} /></div>}
        <Field label="Description" hint="Optional: flavour, size, veg/non-veg…"><textarea className="input" rows={3} value={form.description} onChange={(e) => set('description', e.target.value)} maxLength={500} /></Field>
        <label className="flex items-center gap-3"><input type="checkbox" className="h-5 w-5 accent-onyx" checked={form.isActive} onChange={(e) => set('isActive', e.target.checked)} /> Visible to customers</label>
        <label className="flex items-center gap-3"><input type="checkbox" className="h-5 w-5 accent-onyx" checked={form.isFeatured} onChange={(e) => set('isFeatured', e.target.checked)} /> Feature on the homepage</label>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex gap-2 pt-2">
          <button className="btn btn-solid flex-1" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className="btn flex-1" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  )
}
