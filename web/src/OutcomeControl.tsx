import { useState } from 'react'
import { errorText, type Api } from './api'
import type { CarView, OutcomeStatus } from './types'

const LABEL: Record<OutcomeStatus, string> = { passed: 'Passed', contacted: 'Contacted', bought: 'Bought', sold: 'Sold' }

const toPrice = (s: string): number | null | 'bad' => {
  const t = s.replace(/[$,\s]/g, '')
  if (t === '') return null
  return /^\d+$/.test(t) && Number(t) > 0 ? Number(t) : 'bad'
}

/** What happened with the car: passed / contacted / bought / sold, with prices for bought and sold. */
export function OutcomeControl({ car, api }: { car: CarView; api: Api }) {
  const [status, setStatus] = useState<OutcomeStatus | ''>(car.outcome?.status ?? '')
  const [paid, setPaid] = useState(car.outcome?.price_paid?.toString() ?? '')
  const [sold, setSold] = useState(car.outcome?.sold_price?.toString() ?? '')
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const showPaid = status === 'bought' || status === 'sold'
  const showSold = status === 'sold'

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!status) return
    const pricePaid = showPaid ? toPrice(paid) : null
    const soldPrice = showSold ? toPrice(sold) : null
    if (pricePaid === 'bad' || soldPrice === 'bad') {
      setNote({ ok: false, text: 'Enter prices as whole dollars, like 142000.' })
      return
    }
    setSaving(true)
    setNote(null)
    try {
      await api.setOutcome(car.id, { status, price_paid: pricePaid, sold_price: soldPrice })
      setNote({ ok: true, text: 'Saved' })
    } catch (err) {
      setNote({ ok: false, text: errorText(err) })
    } finally {
      setSaving(false)
    }
  }

  const fid = (k: string) => `${k}-${car.id}`
  return (
    <form className="outcome" onSubmit={save}>
      <label htmlFor={fid('outcome')}>Outcome</label>
      <select id={fid('outcome')} value={status} onChange={(e) => setStatus(e.target.value as OutcomeStatus | '')}>
        <option value="">Not decided</option>
        {(Object.keys(LABEL) as OutcomeStatus[]).map((s) => (
          <option key={s} value={s}>
            {LABEL[s]}
          </option>
        ))}
      </select>
      {showPaid && (
        <>
          <label htmlFor={fid('paid')}>Price paid</label>
          <input id={fid('paid')} inputMode="numeric" placeholder="Price paid" value={paid} onChange={(e) => setPaid(e.target.value)} />
        </>
      )}
      {showSold && (
        <>
          <label htmlFor={fid('sold')}>Sold price</label>
          <input id={fid('sold')} inputMode="numeric" placeholder="Sold price" value={sold} onChange={(e) => setSold(e.target.value)} />
        </>
      )}
      <button type="submit" className="btn" disabled={!status || saving}>
        {saving ? 'Saving…' : 'Save outcome'}
      </button>
      {note && (
        <span className={note.ok ? 'note' : 'note note-error'} role={note.ok ? 'status' : 'alert'}>
          {note.text}
        </span>
      )}
    </form>
  )
}
