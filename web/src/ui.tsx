import type { ReactNode } from 'react'
import { inr, sizedImage, type Product } from './lib'

// Thin 1.5px line icons (theme: minimal strokes).
const ICONS = {
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
  bag: <><path d="M5 8h14l-1 12H6L5 8Z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  right: <path d="M5 12h14M13 6l6 6-6 6" />,
  left: <path d="M19 12H5M11 6l-6 6 6 6" />,
  check: <path d="m5 12 5 5 9-10" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  bell: <><path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15L6 16Z" /><path d="M10 20a2 2 0 0 0 4 0" /></>,
  bellOff: <><path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15L6 16Z" /><path d="M10 20a2 2 0 0 0 4 0M4 4l16 16" /></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  grid: <><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" /></>,
  receipt: <><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z" /><path d="M9 8h6M9 12h6" /></>,
  box: <><path d="m4 8 8-4 8 4v8l-8 4-8-4V8Z" /><path d="m4 8 8 4 8-4M12 12v8" /></>,
  layers: <><path d="m12 4 8 4-8 4-8-4 8-4Z" /><path d="m4 12 8 4 8-4M4 16l8 4 8-4" /></>,
  chart: <><path d="M4 20V4M4 20h16" /><path d="M8 16v-4M12 16V8M16 16v-6" /></>,
  sliders: <><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></>,
  logout: <><path d="M15 4h4v16h-4" /><path d="m10 8-4 4 4 4M6 12h10" /></>,
  upload: <><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v4h16v-4" /></>,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16v4Z" />,
  alert: <><path d="M12 3 2 20h20L12 3Z" /><path d="M12 10v4M12 17v.5" /></>,
  phone: <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z" />,
  moon: <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z" />,
  power: <><path d="M12 3v8" /><path d="M6.3 6.3a8 8 0 1 0 11.4 0" /></>,
  refresh: <><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 5v6h-6" /></>,
  copy: <><path d="M8 8h12v12H8z" /><path d="M16 8V4H4v12h4" /></>,
  pin: <><path d="M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12Z" /><circle cx="12" cy="9" r="2.5" /></>,
}
export type IconName = keyof typeof ICONS

export function Icon({ name, size = 20, className = '' }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 ${className}`}>
      {ICONS[name]}
    </svg>
  )
}

const initials = (name: string) => name.replace(/\(.*?\)/g, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('')

/** Product photo on a linen tile; white photo backgrounds blend into the tile. Falls back to a typographic tile. */
export function ProductImage({ product, width = 400, className = '' }: { product: Pick<Product, 'name' | 'imageUrl'>; width?: number; className?: string }) {
  return (
    <div className={`relative flex aspect-square items-center justify-center overflow-hidden bg-linen ${className}`}>
      {product.imageUrl ? (
        <img src={sizedImage(product.imageUrl, width)} alt={product.name} loading="lazy" className="h-full w-full object-contain p-[8%] mix-blend-multiply transition-transform duration-[600ms] ease-(--ease-soft) group-hover:scale-105" />
      ) : (
        <span aria-hidden="true" className="display select-none text-[clamp(2.5rem,9vw,4.5rem)] text-espresso/70 transition-transform duration-[600ms] ease-(--ease-soft) group-hover:scale-110">
          {initials(product.name)}
        </span>
      )}
    </div>
  )
}

/** Selling price, plus MRP: struck through only when the selling price is lower. */
export function Price({ price, mrp, large = false }: { price: number; mrp: number | null; large?: boolean }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className={`font-bold ${large ? 'text-2xl' : 'text-base'}`}>{inr(price)}</span>
      {mrp !== null && mrp !== price && (
        <span className={`text-xs text-espresso ${mrp > price ? 'line-through' : ''}`}>
          {mrp > price ? <span className="sr-only">Was </span> : 'MRP '}
          {inr(mrp)}
        </span>
      )}
    </div>
  )
}

export function Stepper({ value, max, onChange, label }: { value: number; max: number; onChange: (n: number) => void; label: string }) {
  return (
    <div className="flex h-10 items-stretch rounded-xs bg-onyx text-parchment" role="group" aria-label={`Quantity of ${label}`}>
      <button type="button" onClick={() => onChange(value - 1)} className="flex w-11 items-center justify-center transition-colors hover:bg-roast" aria-label={`Remove one ${label}`}>
        <Icon name="minus" size={16} />
      </button>
      <span key={value} className="flex min-w-8 flex-1 animate-fade items-center justify-center font-bold tabular-nums" aria-live="polite">{value}</span>
      <button type="button" onClick={() => onChange(value + 1)} disabled={value >= max} className="flex w-11 items-center justify-center transition-colors hover:bg-roast disabled:opacity-40" aria-label={`Add one more ${label}`}>
        <Icon name="plus" size={16} />
      </button>
    </div>
  )
}

export function Notice({ tone = 'info', children, className = '' }: { tone?: 'info' | 'warn' | 'error' | 'ok'; children: ReactNode; className?: string }) {
  const styles = { info: 'border-onyx', warn: 'border-saffron bg-saffron/15', error: 'border-danger text-danger bg-danger/5', ok: 'border-ok text-ok bg-ok/5' }[tone]
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`animate-fade border-l-2 px-4 py-3 text-sm ${styles} ${className}`}>
      {children}
    </div>
  )
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-16 text-espresso" role="status">
      <span className="h-4 w-4 animate-spin rounded-full border border-onyx border-t-transparent" />
      <span className="caption">{label}…</span>
    </div>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="caption block text-onyx">{label}</span>
      {children}
      {hint && <span className="block text-xs text-espresso">{hint}</span>}
    </label>
  )
}

/** Small status dot: saffron = open/active, pulses gently. */
export const Dot = ({ on }: { on: boolean }) => (
  <span className={`inline-block h-2 w-2 rounded-full ${on ? 'animate-pulse-dot bg-saffron' : 'bg-walnut'}`} aria-hidden="true" />
)
