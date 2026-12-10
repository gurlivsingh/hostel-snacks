import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../lib'
import { Field, Notice, Spinner } from '../ui'
import { PageTitle } from './AdminApp'
import { ImageInput } from './Products'

type StoreSettings = {
  storeName: string; logoUrl: string | null; hostelName: string; roomNumber: string; pickupInstructions: string
  contactNumber: string; upiId: string; upiName: string; isOpen: boolean; lowStockThreshold: number; minOrderValue: number
}

export default function Settings() {
  const [form, setForm] = useState<StoreSettings>()
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { api<StoreSettings>('/api/admin/settings').then(setForm, (e: Error) => setError(e.message)) }, [])
  if (!form) return error ? <Notice tone="error">{error}</Notice> : <Spinner />

  const set = <K extends keyof StoreSettings>(key: K, value: StoreSettings[K]) => { setForm({ ...form, [key]: value }); setSaved(false) }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      setForm(await api<StoreSettings>('/api/admin/settings', { method: 'PUT', body: { ...form, logoUrl: form!.logoUrl ?? '' } }))
      setSaved(true)
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  return (
    <form onSubmit={submit} className="max-w-2xl animate-rise space-y-8">
      <PageTitle title="Settings" />

      <section className="space-y-4">
        <h2 className="caption text-onyx">Store</h2>
        <Field label="Store name"><input className="input" value={form.storeName} onChange={(e) => set('storeName', e.target.value)} required maxLength={60} /></Field>
        <Field label="Logo" hint="Square images look best. Upload needs CLOUDINARY_URL; otherwise paste a link.">
          <ImageInput value={form.logoUrl ?? ''} onChange={(url) => set('logoUrl', url || null)} />
        </Field>
        {form.logoUrl && <img src={form.logoUrl} alt="Logo preview" className="h-16 w-16 object-cover" />}
        <label className="flex items-start gap-3">
          <input type="checkbox" className="mt-0.5 h-5 w-5 accent-onyx" checked={form.isOpen} onChange={(e) => set('isOpen', e.target.checked)} />
          <span>Store is open for orders<span className="block text-sm text-espresso">Untick to pause orders. Customers can still browse the menu and prices.</span></span>
        </label>
      </section>

      <section className="hairline space-y-4 border-t pt-8">
        <h2 className="caption text-onyx">Pickup</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Hostel name"><input className="input" value={form.hostelName} onChange={(e) => set('hostelName', e.target.value)} maxLength={80} placeholder="e.g. Block B, Boys Hostel" /></Field>
          <Field label="Pickup room number" hint="Shown to customers once you confirm their payment."><input className="input" value={form.roomNumber} onChange={(e) => set('roomNumber', e.target.value)} maxLength={20} placeholder="e.g. 214" /></Field>
        </div>
        <Field label="Pickup instructions"><textarea className="input" rows={3} value={form.pickupInstructions} onChange={(e) => set('pickupInstructions', e.target.value)} maxLength={500} placeholder="e.g. Knock twice and show your order ID." /></Field>
        <Field label="Contact number"><input className="input" value={form.contactNumber} onChange={(e) => set('contactNumber', e.target.value)} inputMode="tel" maxLength={20} /></Field>
      </section>

      <section className="hairline space-y-4 border-t pt-8">
        <h2 className="caption text-onyx">UPI payments</h2>
        <p className="text-sm text-espresso">Customers get a QR code for this UPI ID with their exact order amount filled in. Check every payment in your UPI app before confirming it under Orders.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Your UPI ID" hint="As shown in your UPI app, e.g. name@okaxis.">
            <input className="input" value={form.upiId} onChange={(e) => set('upiId', e.target.value.trim())} maxLength={100} autoCapitalize="none" spellCheck={false} placeholder="name@okaxis" />
          </Field>
          <Field label="Name on the account" hint="Shown to customers in their UPI app.">
            <input className="input" value={form.upiName} onChange={(e) => set('upiName', e.target.value)} maxLength={60} />
          </Field>
        </div>
      </section>

      <section className="hairline space-y-4 border-t pt-8">
        <h2 className="caption text-onyx">Rules</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Default low-stock alert" hint="Used when a product has no alert level of its own."><input className="input" type="number" min={0} step={1} value={form.lowStockThreshold} onChange={(e) => set('lowStockThreshold', Number(e.target.value))} /></Field>
          <Field label="Minimum order value (₹)" hint="0 = no minimum."><input className="input" type="number" min={0} step={1} value={form.minOrderValue} onChange={(e) => set('minOrderValue', Number(e.target.value))} /></Field>
        </div>
      </section>

      {error && <Notice tone="error">{error}</Notice>}
      {saved && <Notice tone="ok">Saved. Customers see the changes right away.</Notice>}
      <button className="btn btn-solid w-full sm:w-auto" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>
    </form>
  )
}
