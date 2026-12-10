import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { dateTime, inr, rpc } from '../lib'
import { Icon, Notice, Spinner } from '../ui'
import { useLiveVersion } from './AdminApp'
import { Stat } from './Dashboard'
import type { AdminProduct } from './Products'

type Txn = { id: string; transactionType: 'RESTOCK' | 'ADJUSTMENT'; quantity: number; previousStock: number; newStock: number; note: string | null; createdAt: string; product: { name: string } }
const TYPE_LABEL: Record<Txn['transactionType'], string> = { RESTOCK: 'Added', ADJUSTMENT: 'Adjusted' }

/** The stock portal: every product with its count, one-tap -1/+1, bigger changes, a full recount, and the history of every change. */
export default function StockList() {
  const live = useLiveVersion()
  const [params, setParams] = useSearchParams()
  const view = params.get('view') ?? 'all'
  const [search, setSearch] = useState('')
  const [products, setProducts] = useState<AdminProduct[]>()
  const [counting, setCounting] = useState(false)
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [restock, setRestock] = useState<AdminProduct | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [historyKey, setHistoryKey] = useState(0)
  const refresh = useCallback(() => rpc<AdminProduct[]>('admin_products').then(setProducts, (e: Error) => setError(e.message)), [])
  useEffect(() => { if (!counting) refresh() }, [refresh, live, counting])

  const needle = search.trim().toLowerCase()
  const shown = (products ?? []).filter(
    (p) => (view === 'low' ? p.lowStock : view === 'out' ? p.stock === 0 : true) && (!needle || p.name.toLowerCase().includes(needle)),
  )
  const groups = [...new Set(shown.map((p) => p.category.name))].map((name) => ({ name, items: shown.filter((p) => p.category.name === name) }))
  const changed = (products ?? []).filter((p) => counts[p.id] !== undefined && counts[p.id] !== '' && Number(counts[p.id]) !== p.stock)

  async function nudge(p: AdminProduct, delta: 1 | -1) {
    setSaving(p.id)
    setError('')
    setMessage('')
    setProducts((list) => list?.map((x) => (x.id === p.id ? { ...x, stock: x.stock + delta } : x))) // show it at once; refresh below corrects it
    try {
      await rpc('admin_adjust_stock', { p_changes: [{ productId: p.id, type: delta > 0 ? 'RESTOCK' : 'ADJUSTMENT', delta }], p_note: delta > 0 ? '+1 on stock page' : '−1 on stock page' })
      setHistoryKey((k) => k + 1)
    } catch (e) {
      setError((e as Error).message)
    }
    await refresh()
    setSaving(null)
  }

  async function saveCounts() {
    setError('')
    try {
      await rpc('admin_adjust_stock', {
        p_changes: changed.map((p) => ({ productId: p.id, type: 'ADJUSTMENT', set: Number(counts[p.id]), expected: p.stock })), p_note: 'Stock count',
      })
      setMessage(`Saved ${changed.length} stock ${changed.length === 1 ? 'count' : 'counts'}.`)
      setCounting(false)
      setCounts({})
      setHistoryKey((k) => k + 1)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const all = products ?? []
  const units = all.reduce((n, p) => n + p.stock, 0)
  const atCost = all.reduce((n, p) => n + p.stock * (p.cost ?? 0), 0)
  const atPrice = all.reduce((n, p) => n + p.stock * p.price, 0)
  const noCost = all.filter((p) => p.stock > 0 && p.cost == null)
  const rupees = (n: number) => inr(Math.round(n))

  return (
    <section className="mt-10">
      {products && (
        <div className="mb-8">
          <h2 className="caption text-onyx">Total inventory</h2>
          <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Items in stock" value={units} />
            <Stat label="Value at cost" value={rupees(atCost)} />
            <Stat label="Value at selling price" value={rupees(atPrice)} />
            <Stat label="Profit if all sold" value={noCost.length ? '–' : rupees(atPrice - atCost)} />
          </div>
          {noCost.length > 0 && (
            <p className="mt-2 text-sm text-espresso">
              {noCost.length} {noCost.length === 1 ? 'product in stock has' : 'products in stock have'} no cost price yet ({noCost.slice(0, 3).map((p) => p.name).join(', ')}{noCost.length > 3 ? '…' : ''}), so the value at cost is too low. Add it under Products → Edit.
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="no-scrollbar flex gap-2 overflow-x-auto">
          {[['all', 'All'], ['low', 'Low'], ['out', 'Out of stock']].map(([key, label]) => (
            <button key={key} type="button" className="chip shrink-0" aria-pressed={view === key} onClick={() => setParams(key === 'all' ? {} : { view: key }, { replace: true })}>
              {label} {products && <span className="opacity-60">{key === 'low' ? products.filter((p) => p.lowStock).length : key === 'out' ? products.filter((p) => p.stock === 0).length : products.length}</span>}
            </button>
          ))}
        </div>
        {counting ? (
          <div className="flex gap-2">
            <button type="button" className="btn btn-solid btn-sm" disabled={!changed.length} onClick={saveCounts}><Icon name="check" size={16} /> Save {changed.length || ''} changes</button>
            <button type="button" className="btn btn-sm" onClick={() => { setCounting(false); setCounts({}) }}>Cancel</button>
          </div>
        ) : (
          <button type="button" className="btn btn-sm" onClick={() => { setCounting(true); setMessage('') }}><Icon name="edit" size={16} /> Count everything</button>
        )}
      </div>
      <label className="relative mt-3 block">
        <span className="sr-only">Find a product</span>
        <Icon name="search" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-espresso" />
        <input className="input pl-10" type="search" placeholder="Find a product" value={search} onChange={(e) => setSearch(e.target.value)} />
      </label>

      {counting && <Notice className="mt-4">Type how many you actually have of each product, then save. Boxes you don't change are skipped.</Notice>}
      {message && <Notice tone="ok" className="mt-4">{message}</Notice>}
      {error && <Notice tone="error" className="mt-4">{error}</Notice>}

      {!products ? <Spinner /> : (
        <div className="mt-4">
          {groups.length === 0 && <p className="py-10 text-center text-espresso">Nothing here.</p>}
          {groups.map((g) => (
            <div key={g.name} className="mt-6 first:mt-0">
              <h3 className="caption text-onyx">{g.name}</h3>
              <ul className="hairline mt-2 divide-y divide-stone border-y">
                {g.items.map((p) => (
                  <li key={p.id} className={`flex items-center gap-2 py-2 sm:gap-3 ${p.isActive ? '' : 'opacity-60'}`}>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-bold">{p.name}</p>
                      <p className="text-xs text-espresso">
                        ₹{p.price}{p.cost != null && ` · cost ₹${p.cost}`}{!p.isActive && ' · hidden'}
                        {p.stock === 0 ? <b className="text-danger"> · out of stock</b> : p.lowStock && <b className="text-onyx"> · low (alert at {p.threshold})</b>}
                      </p>
                    </div>
                    {counting ? (
                      <input
                        className="input w-24 text-right" type="number" min={0} step={1} inputMode="numeric" aria-label={`Stock count for ${p.name}`}
                        value={counts[p.id] ?? String(p.stock)} onChange={(e) => setCounts((c) => ({ ...c, [p.id]: e.target.value }))}
                      />
                    ) : (
                      <>
                        <div className="flex items-center">
                          <button type="button" className="btn h-10 w-10 p-0" disabled={saving === p.id || p.stock === 0} onClick={() => nudge(p, -1)} aria-label={`Remove one ${p.name}`}><Icon name="minus" size={18} /></button>
                          <span className={`w-12 text-center text-xl font-bold tabular-nums ${p.stock === 0 ? 'text-danger' : ''}`} aria-live="polite" aria-label={`${p.name} stock`}>{p.stock}</span>
                          <button type="button" className="btn h-10 w-10 p-0" disabled={saving === p.id} onClick={() => nudge(p, 1)} aria-label={`Add one ${p.name}`}><Icon name="plus" size={18} /></button>
                        </div>
                        <button type="button" className="btn h-10 w-10 p-0" onClick={() => setRestock(p)} aria-label={`Add or remove several ${p.name}`} title="Add or remove several"><Icon name="layers" size={18} /></button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      <History products={products ?? []} refreshKey={historyKey + live} />
      {restock && <RestockDialog product={restock} onClose={() => setRestock(null)} onDone={(msg) => { setRestock(null); setMessage(msg); refresh(); setHistoryKey((k) => k + 1) }} />}
    </section>
  )
}

function RestockDialog({ product, onClose, onDone }: { product: AdminProduct; onClose: () => void; onDone: (message: string) => void }) {
  const [mode, setMode] = useState<'add' | 'remove'>('add')
  const [quantity, setQuantity] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const n = Math.floor(Number(quantity))
  async function submit() {
    setBusy(true)
    setError('')
    try {
      await rpc('admin_adjust_stock', { p_changes: [{ productId: product.id, type: mode === 'add' ? 'RESTOCK' : 'ADJUSTMENT', delta: mode === 'add' ? n : -n }], p_note: note || null })
      onDone(`${product.name}: ${mode === 'add' ? 'added' : 'removed'} ${n}. New stock ${product.stock + (mode === 'add' ? n : -n)}.`)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label={`Change stock for ${product.name}`}>
      <button type="button" className="absolute inset-0 animate-fade bg-roast/60" onClick={onClose} aria-label="Close" />
      <form onSubmit={(e) => { e.preventDefault(); submit() }} className="relative w-full max-w-sm animate-rise space-y-4 bg-parchment p-6">
        <p className="caption">Current stock: {product.stock}</p>
        <h2 className="display text-4xl">{product.name}</h2>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="chip justify-center" aria-pressed={mode === 'add'} onClick={() => setMode('add')}>Add (bought)</button>
          <button type="button" className="chip justify-center" aria-pressed={mode === 'remove'} onClick={() => setMode('remove')}>Remove (damaged…)</button>
        </div>
        <input className="input text-lg" type="number" min={1} step={1} inputMode="numeric" placeholder="Quantity" value={quantity} onChange={(e) => setQuantity(e.target.value)} autoFocus aria-label="Quantity" />
        <input className="input" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} aria-label="Note" />
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex gap-2">
          <button className="btn btn-solid flex-1" disabled={busy || !(n > 0)}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className="btn flex-1" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  )
}

function History({ products, refreshKey }: { products: AdminProduct[]; refreshKey: number }) {
  const [productId, setProductId] = useState('')
  const [type, setType] = useState('')
  const [rows, setRows] = useState<Txn[]>([])
  const [total, setTotal] = useState(0)
  const [error, setError] = useState('')
  const fetchPage = useCallback(async (skip: number) => {
    try {
      const res = await rpc<{ rows: Txn[]; total: number }>('admin_stock_history', { p_product_id: productId || null, p_type: type || null, p_take: 30, p_skip: skip })
      setRows((r) => (skip ? [...r, ...res.rows] : res.rows))
      setTotal(res.total)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [productId, type])
  useEffect(() => { fetchPage(0) }, [fetchPage, refreshKey])

  return (
    <section className="mt-14">
      <h2 className="display text-4xl">Stock history</h2>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <select className="input" value={productId} onChange={(e) => setProductId(e.target.value)} aria-label="Filter history by product">
          <option value="">All products</option>
          {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select className="input" value={type} onChange={(e) => setType(e.target.value)} aria-label="Filter history by type">
          <option value="">All changes</option>
          {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      {error && <Notice tone="error" className="mt-4">{error}</Notice>}
      <ul className="hairline mt-4 divide-y divide-stone border-y text-sm">
        {rows.length === 0 && <li className="py-8 text-center text-espresso">No stock changes yet.</li>}
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
            <div className="min-w-0">
              <p className="font-bold">{r.product.name}</p>
              <p className="text-xs text-espresso">{TYPE_LABEL[r.transactionType]}{r.note && ` · ${r.note}`} · {dateTime(r.createdAt)}</p>
            </div>
            <p className="tabular-nums">
              <b className={r.quantity < 0 ? 'text-danger' : 'text-ok'}>{r.quantity > 0 ? '+' : ''}{r.quantity}</b>
              <span className="text-espresso"> · {r.previousStock} → {r.newStock}</span>
            </p>
          </li>
        ))}
      </ul>
      {rows.length < total && <button type="button" className="btn mt-4 w-full" onClick={() => fetchPage(rows.length)}>Load more</button>}
    </section>
  )
}
