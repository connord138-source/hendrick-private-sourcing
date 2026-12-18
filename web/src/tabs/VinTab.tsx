import { useState } from 'react'
import { ApiError, errorText, type Api } from '../api'
import { postLinks } from '../CarCard'
import { carTitle, money } from '../format'
import { Empty, LoadError, Loading } from '../Status'
import type { CarView } from '../types'
import { useLoad } from '../useLoad'

const VIN_ERRORS: Record<string, string> = {
  invalid_vin: "That VIN isn't valid",
  mileage_required: 'Enter the mileage',
  invalid_mileage: 'Enter the mileage as a whole number of miles',
  vin_in_use: 'That VIN is already on another car',
}

function VinCard({ car, api, onDone }: { car: CarView; api: Api; onDone: (id: string) => void }) {
  const [vin, setVin] = useState('')
  const [mileage, setMileage] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const needsMileage = car.mileage === null
  const titleId = `vin-title-${car.id}`
  const fid = (k: string) => `${k}-${car.id}`

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    let miles: number | undefined
    if (needsMileage && mileage.trim() !== '') {
      const clean = mileage.replace(/[,\s]/g, '')
      if (!/^\d+$/.test(clean)) return setError(VIN_ERRORS.invalid_mileage)
      miles = Number(clean)
    }
    setSaving(true)
    setError(null)
    try {
      await api.setVin(car.id, vin.trim(), miles)
      onDone(car.id)
    } catch (err) {
      setError(err instanceof ApiError && VIN_ERRORS[err.code] ? VIN_ERRORS[err.code] : errorText(err))
      setSaving(false)
    }
  }

  return (
    <article className="car car-vin" aria-labelledby={titleId}>
      <div className="car-body">
        <header className="car-head">
          <h2 id={titleId}>{carTitle(car)}</h2>
        </header>
        <p className="vin-price">{money(car.asking)}</p>
        <p className="links">
          {postLinks(car).map((l) => (
            <a key={l.href} href={l.href} target="_blank" rel="noopener">
              {l.label}
            </a>
          ))}
        </p>
        <form className="vin-form" onSubmit={submit}>
          <div className="field">
            <label htmlFor={fid('vin')}>VIN</label>
            <input
              id={fid('vin')}
              value={vin}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              maxLength={17}
              onChange={(e) => setVin(e.target.value)}
            />
          </div>
          {needsMileage && (
            <div className="field">
              <label htmlFor={fid('mileage')}>Mileage</label>
              <input id={fid('mileage')} inputMode="numeric" value={mileage} onChange={(e) => setMileage(e.target.value)} />
            </div>
          )}
          <button type="submit" className="btn btn-primary" disabled={saving || vin.trim() === ''}>
            {saving ? 'Sending…' : 'Submit VIN'}
          </button>
          {error && (
            <p className="note note-error" role="alert">
              {error}
            </p>
          )}
        </form>
      </div>
    </article>
  )
}

/** Cars with no VIN or no mileage: ask the seller, type it in, and the car goes to valuation. */
export function VinTab({ api }: { api: Api }) {
  const { data, setData, error, loading, reload } = useLoad(() => api.listCars('needs_vin'), 'needs_vin')
  const [done, setDone] = useState(0)

  const onDone = (id: string) => {
    setData((cars) => cars?.filter((c) => c.id !== id) ?? null)
    setDone((n) => n + 1)
  }

  return (
    <section className="tab">
      {done > 0 && (
        <p className="note" role="status">
          Saved. {done === 1 ? 'That car is' : `Those ${done} cars are`} queued for a SpecScan value.
        </p>
      )}
      {loading && !data ? (
        <Loading what="cars" />
      ) : error ? (
        <LoadError message={error} onRetry={reload} />
      ) : !data || data.length === 0 ? (
        <Empty title="Every car has a VIN">When a listing leaves out the VIN or mileage, it shows up here so you can ask the seller.</Empty>
      ) : (
        <div className="cars">
          {data.map((car) => (
            <VinCard key={car.id} car={car} api={api} onDone={onDone} />
          ))}
        </div>
      )}
    </section>
  )
}
