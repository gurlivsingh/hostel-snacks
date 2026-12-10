import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, inr } from '../lib'
import { Icon, Notice, Spinner } from '../ui'
import { PageTitle, useLiveVersion } from './AdminApp'
import StockList from './Inventory'

type HomeData = {
  isOpen: boolean; ordersToday: number; revenueToday: number; toConfirm: number; toPack: number; ready: number
  setup: { roomNumber: boolean; upiId: boolean; stockEntered: boolean; imageUploads: boolean }
}

export const shortDate = (key: string) => new Date(`${key}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

/** Single-series bar chart: one ink, hover/focus tooltip per bar, no legend (the heading names the series). */
export function BarChart({ data, format, height = 160 }: { data: { key: string; label: string; value: number; detail?: string }[]; format: (n: number) => string; height?: number }) {
  const max = Math.max(1, ...data.map((d) => d.value))
  const every = Math.ceil(data.length / 8)
  return (
    <div>
      <div className="hairline flex items-end gap-[2px] border-b" style={{ height }}>
        {data.map((d) => (
          <div key={d.key} tabIndex={0} role="img" aria-label={`${d.label}: ${format(d.value)}${d.detail ? `, ${d.detail}` : ''}`} className="group relative flex h-full flex-1 items-end outline-none">
            <div className="w-full rounded-t-[2px] bg-onyx transition-[height,background-color] duration-700 ease-(--ease-soft) group-hover:bg-saffron group-focus-visible:bg-saffron" style={{ height: `${(d.value / max) * 100}%`, minHeight: d.value ? 2 : 0 }} />
            <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden -translate-x-1/2 bg-onyx px-3 py-2 text-xs whitespace-nowrap text-parchment group-hover:block group-focus-visible:block">
              <b>{format(d.value)}</b> · {d.label}{d.detail && <><br />{d.detail}</>}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-[2px] text-[11px] text-espresso">
        {data.map((d, i) => <span key={d.key} className="flex-1 truncate text-center">{i % every === 0 ? d.label : ''}</span>)}
      </div>
    </div>
  )
}

export function Stat({ label, value, to, tone }: { label: string; value: string | number; to?: string; tone?: 'warn' | 'alert' }) {
  const body = (
    <>
      <p className="caption">{label}</p>
      <p className={`mt-3 text-3xl font-bold tabular-nums ${tone === 'alert' ? 'text-danger' : ''}`}>{value}</p>
      {tone === 'warn' && <span className="absolute top-4 right-4 h-2 w-2 rounded-full bg-saffron" aria-hidden="true" />}
    </>
  )
  const cls = 'hairline relative block border p-4 transition-colors duration-300 sm:p-5'
  return to ? <Link to={to} className={`${cls} hover:bg-ivory`}>{body}</Link> : <div className={cls}>{body}</div>
}

/** Admin home: open/pause switch, payments waiting to be checked, today's numbers, then the stock portal. */
export default function Dashboard() {
  const live = useLiveVersion()
  const [data, setData] = useState<HomeData>()
  const [error, setError] = useState('')
  const [toggling, setToggling] = useState(false)
  const refresh = useCallback(() => api<HomeData>('/api/admin/dashboard').then(setData, (e: Error) => setError(e.message)), [])
  useEffect(() => { refresh() }, [refresh, live])

  async function toggleStore() {
    setToggling(true)
    setError('')
    try {
      await api('/api/admin/settings/open', { body: { isOpen: !data!.isOpen } })
      await refresh()
    } catch (e) {
      setError((e as Error).message)
    }
    setToggling(false)
  }

  if (!data) return error ? <Notice tone="error">{error}</Notice> : <Spinner />
  const missing = Object.entries({
    roomNumber: ['Set the pickup room number', '/admin/settings'],
    upiId: ['Add your UPI ID so customers can pay', '/admin/settings'],
    stockEntered: ['Enter your stock below', ''],
    imageUploads: ['Optional: add CLOUDINARY_URL to upload product photos (see README)', ''],
  }).filter(([k]) => !data.setup[k as keyof HomeData['setup']])

  return (
    <div className="animate-rise">
      <PageTitle title="Stock" />

      <section className={`flex flex-wrap items-center justify-between gap-4 p-5 ${data.isOpen ? 'bg-onyx text-parchment' : 'hairline border bg-ivory'}`}>
        <div>
          <p className="flex items-center gap-2 text-lg font-bold uppercase">
            <span className={`h-2.5 w-2.5 rounded-full ${data.isOpen ? 'animate-pulse-dot bg-saffron' : 'bg-walnut'}`} />
            Store is {data.isOpen ? 'open' : 'closed'}
          </p>
          <p className={`text-sm ${data.isOpen ? 'text-parchment/75' : 'text-espresso'}`}>{data.isOpen ? 'Customers can place orders.' : 'Customers can browse, but cannot order.'}</p>
        </div>
        <button type="button" onClick={toggleStore} disabled={toggling} className={`btn ${data.isOpen ? 'btn-light' : 'btn-solid'}`}>
          <Icon name="power" size={18} /> {data.isOpen ? 'Pause orders' : 'Open store'}
        </button>
      </section>
      {error && <Notice tone="error" className="mt-4">{error}</Notice>}

      {data.toConfirm > 0 && (
        <Link to="/admin/orders?status=confirm" className="mt-4 flex animate-rise items-center justify-between gap-3 bg-saffron p-5 text-onyx transition-opacity hover:opacity-90">
          <span className="flex items-center gap-3 text-lg font-bold">
            <Icon name="bell" /> {data.toConfirm} {data.toConfirm === 1 ? 'payment' : 'payments'} to check
          </span>
          <Icon name="right" />
        </Link>
      )}

      {missing.length > 0 && (
        <section className="mt-6 border-l-2 border-saffron bg-saffron/10 p-5">
          <p className="caption text-onyx">Finish setting up</p>
          <ul className="mt-3 space-y-2 text-sm">
            {missing.map(([key, [text, to]]) => (
              <li key={key} className="flex items-center gap-2"><Icon name="alert" size={16} /> {to ? <Link to={to} className="link">{text}</Link> : text}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Paid orders today" value={data.ordersToday} to="/admin/orders" />
        <Stat label="Sales today" value={inr(data.revenueToday)} to="/admin/analytics" />
        <Stat label="To pack" value={data.toPack} to="/admin/orders?status=new" tone={data.toPack ? 'warn' : undefined} />
        <Stat label="Waiting for pickup" value={data.ready} to="/admin/orders?status=ready" />
      </section>

      <StockList />
    </div>
  )
}
