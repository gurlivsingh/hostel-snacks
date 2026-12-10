import { useEffect, useState } from 'react'
import { inr, rpc } from '../lib'
import { Notice, Spinner } from '../ui'
import { PageTitle, useLiveVersion } from './AdminApp'
import { BarChart, shortDate, Stat } from './Dashboard'

type Summary = { revenue: number; orders: number }
type AnalyticsData = {
  today: Summary; week: Summary; month: Summary; allTimeOrders: number
  range: { from: string; to: string; revenue: number; orders: number; profit: number; noCostRevenue: number }
  daily: { date: string; revenue: number; orders: number; profit: number }[]
  bestSellers: { name: string; quantity: number; revenue: number; profit: number | null }[]
  byCategory: { name: string; revenue: number }[]
}

const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
const daysBefore = (key: string, n: number) => new Date(new Date(`${key}T00:00:00Z`).getTime() - n * 86_400_000).toISOString().slice(0, 10)

export default function Analytics() {
  const live = useLiveVersion()
  const [to, setTo] = useState(istToday)
  const [from, setFrom] = useState(() => daysBefore(istToday(), 29))
  const [data, setData] = useState<AnalyticsData>()
  const [error, setError] = useState('')
  useEffect(() => {
    rpc<AnalyticsData>('admin_analytics', { p_from: from || null, p_to: to || null }).then((d) => { setData(d); setError('') }, (e: Error) => setError(e.message))
  }, [from, to, live])

  const preset = (days: number) => { const t = istToday(); setTo(t); setFrom(daysBefore(t, days - 1)) }
  const maxCategory = Math.max(1, ...(data?.byCategory.map((c) => c.revenue) ?? []))

  return (
    <div className="animate-rise">
      <PageTitle title="Analytics" />
      {error && <Notice tone="error" className="mb-4">{error}</Notice>}
      {!data ? <Spinner /> : (
        <>
          <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Sales today" value={inr(data.today.revenue)} />
            <Stat label="Last 7 days" value={inr(data.week.revenue)} />
            <Stat label="This month" value={inr(data.month.revenue)} />
            <Stat label="Orders, all time" value={data.allTimeOrders} />
          </section>

          <section className="hairline mt-10 flex flex-wrap items-end gap-3 border-t pt-6">
            <label className="space-y-1"><span className="caption block">From</span><input type="date" className="input" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
            <label className="space-y-1"><span className="caption block">To</span><input type="date" className="input" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
            <div className="flex gap-2">
              <button type="button" className="chip" onClick={() => preset(7)}>7 days</button>
              <button type="button" className="chip" onClick={() => preset(30)}>30 days</button>
              <button type="button" className="chip" onClick={() => preset(90)}>90 days</button>
            </div>
          </section>

          <section className="mt-6">
            <p className="text-lg">
              <b>{inr(data.range.revenue)}</b> from <b>{data.range.orders}</b> orders · profit <b>{inr(data.range.profit)}</b>
              <span className="text-espresso"> · {shortDate(data.range.from)} – {shortDate(data.range.to)}</span>
            </p>
            {data.range.noCostRevenue > 0 && (
              <p className="mt-1 text-sm text-espresso">{inr(data.range.noCostRevenue)} of these sales are for products with no cost price, so they are left out of the profit. Add cost prices under Products → Edit.</p>
            )}
            <h2 className="caption mt-6 text-onyx">Daily sales</h2>
            <div className="mt-4"><BarChart format={inr} data={data.daily.map((d) => ({ key: d.date, label: shortDate(d.date), value: d.revenue, detail: `${d.orders} orders · profit ${inr(d.profit)}` }))} /></div>
          </section>

          <section className="mt-12 grid gap-10 lg:grid-cols-2">
            <div>
              <h2 className="caption text-onyx">Best sellers</h2>
              <table className="mt-3 w-full text-sm">
                <thead><tr className="hairline caption border-b text-left"><th className="py-2 font-medium">Product</th><th className="py-2 text-right font-medium">Sold</th><th className="py-2 text-right font-medium">Revenue</th><th className="py-2 text-right font-medium">Profit</th></tr></thead>
                <tbody className="divide-y divide-stone">
                  {data.bestSellers.length === 0 && <tr><td colSpan={4} className="py-6 text-center text-espresso">No sales in this period.</td></tr>}
                  {data.bestSellers.map((b, i) => (
                    <tr key={b.name}><td className="py-2.5"><span className="mr-2 text-espresso tabular-nums">{i + 1}.</span>{b.name}</td><td className="py-2.5 text-right font-bold tabular-nums">{b.quantity}</td><td className="py-2.5 text-right tabular-nums">{inr(b.revenue)}</td><td className="py-2.5 text-right tabular-nums">{b.profit == null ? '–' : inr(b.profit)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <h2 className="caption text-onyx">Revenue by category</h2>
              <ul className="mt-4 space-y-3">
                {data.byCategory.length === 0 && <li className="text-sm text-espresso">No sales in this period.</li>}
                {data.byCategory.map((c) => (
                  <li key={c.name} className="text-sm">
                    <div className="flex justify-between"><span>{c.name}</span><b className="tabular-nums">{inr(c.revenue)}</b></div>
                    <div className="mt-1 h-2 bg-linen"><div className="h-full bg-onyx transition-[width] duration-700 ease-(--ease-soft)" style={{ width: `${(c.revenue / maxCategory) * 100}%` }} /></div>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          <section className="mt-12">
            <h2 className="caption text-onyx">Sales history</h2>
            <div className="mt-3 max-h-96 overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-parchment"><tr className="hairline caption border-b text-left"><th className="py-2 font-medium">Date</th><th className="py-2 text-right font-medium">Orders</th><th className="py-2 text-right font-medium">Revenue</th><th className="py-2 text-right font-medium">Profit</th></tr></thead>
                <tbody className="divide-y divide-stone">
                  {[...data.daily].reverse().map((d) => (
                    <tr key={d.date} className={d.orders ? '' : 'text-espresso'}><td className="py-2">{shortDate(d.date)}</td><td className="py-2 text-right tabular-nums">{d.orders}</td><td className="py-2 text-right tabular-nums">{inr(d.revenue)}</td><td className="py-2 text-right tabular-nums">{inr(d.profit)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  )
}
