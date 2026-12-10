import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, inr } from '../lib'
import { Field, Icon, Notice, ProductImage, Spinner } from '../ui'
import { PageTitle } from './AdminApp'

export type AdminProduct = {
  id: string; name: string; description: string; price: number; mrp: number | null; stock: number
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
      const [p, c] = await Promise.all([api<AdminProduct[]>('/api/admin/products'), api<AdminCategory[]>('/api/admin/categories')])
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
      await api(`/api/admin/products/${p.id}`, { method: 'DELETE' })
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
                  {p.category.name} · {inr(p.price)}{p.mrp ? ` (MRP ${inr(p.mrp)})` : ''} · Stock <b className={p.stock === 0 ? 'text-danger' : 'text-onyx'}>{p.stock}</b>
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
  const call = async (path: string, method: string, body?: unknown) => {
    setError('')
    try {
      await api(path, { method, body })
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
            <input className="input" defaultValue={c.name} aria-label="Category name" onBlur={(e) => e.target.value.trim() !== c.name && call(`/api/admin/categories/${c.id}`, 'PUT', { name: e.target.value, sortOrder: c.sortOrder })} />
            <button type="button" className="btn btn-sm" disabled={i === 0} aria-label={`Move ${c.name} up`} onClick={async () => { const above = categories[i - 1]; if (await call(`/api/admin/categories/${above.id}`, 'PUT', { name: above.name, sortOrder: i })) await call(`/api/admin/categories/${c.id}`, 'PUT', { name: c.name, sortOrder: i - 1 }) }}>↑</button>
            <span className="w-16 text-center text-xs text-espresso">{c._count.products} items</span>
            <button type="button" className="btn btn-sm" aria-label={`Delete ${c.name}`} onClick={() => confirm(`Delete category "${c.name}"?`) && call(`/api/admin/categories/${c.id}`, 'DELETE')}><Icon name="trash" size={16} /></button>
          </div>
        ))}
        <form className="flex gap-2 pt-2" onSubmit={async (e) => { e.preventDefault(); if (await call('/api/admin/categories', 'POST', { name, sortOrder: categories.length })) setName('') }}>
          <input className="input" placeholder="New category name" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn btn-solid" disabled={!name.trim()}>Add</button>
        </form>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </details>
  )
}

const readAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('Could not read that file.'))
    reader.readAsDataURL(file)
  })

export function ImageInput({ value, onChange }: { value: string; onChange: (url: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function upload(file?: File) {
    if (!file) return
    if (file.size > 5 * 1024 * 1024) return setError('Image is too large (max 5 MB).')
    setBusy(true)
    setError('')
    try {
      onChange((await api<{ url: string }>('/api/admin/upload', { body: { dataUrl: await readAsDataUrl(file) } })).url)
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
      price: Number(form.price), mrp: numberOrNull(form.mrp), lowStockThreshold: numberOrNull(form.lowStockThreshold),
      isActive: form.isActive, isFeatured: form.isFeatured, stock: Number(form.stock),
      ...(product ? { expectedStock: product.stock } : {}),
    }
    try {
      await api(product ? `/api/admin/products/${product.id}` : '/api/admin/products', { method: product ? 'PUT' : 'POST', body })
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
