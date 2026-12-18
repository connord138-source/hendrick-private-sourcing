import { DEFAULT_SETTINGS, type Settings } from '@sourcing/shared'
import { useEffect, useState } from 'react'
import { ApiError, errorText, type Api } from '../api'
import { money } from '../format'
import { LoadError, Loading } from '../Status'
import { useLoad } from '../useLoad'

/** Form values as typed. Margins and alert thresholds are percentages here, fractions in Settings. */
type Form = {
  under: string; mid: string; over: string
  breakLow: string; breakHigh: string
  reconTransport: string; localMiles: string; localFactor: string; farFactor: string
  minYear: string; maxMiles: string; minPrice: string; relistDays: string
  makes: string[]
}

const pct = (f: number) => String(Number((f * 100).toFixed(4)))
const frac = (s: string) => Number((Number(s) / 100).toFixed(6))
const int = (s: string) => Number(s.replace(/[$,\s]/g, ''))

function toForm(s: Settings): Form {
  return {
    under: pct(s.margins.under), mid: pct(s.margins.mid), over: pct(s.margins.over),
    breakLow: String(s.marginBreaks[0]), breakHigh: String(s.marginBreaks[1]),
    reconTransport: String(s.reconTransport), localMiles: String(s.localMiles),
    localFactor: pct(s.localFactor), farFactor: pct(s.farFactor),
    minYear: String(s.minYear), maxMiles: String(s.maxMiles), minPrice: String(s.minPrice),
    relistDays: String(s.relistDays), makes: [...s.makes],
  }
}

function fromForm(f: Form): Settings {
  return {
    margins: { under: frac(f.under), mid: frac(f.mid), over: frac(f.over) },
    marginBreaks: [int(f.breakLow), int(f.breakHigh)],
    reconTransport: int(f.reconTransport),
    localMiles: int(f.localMiles),
    localFactor: frac(f.localFactor),
    farFactor: frac(f.farFactor),
    minYear: int(f.minYear),
    maxMiles: int(f.maxMiles),
    minPrice: int(f.minPrice),
    makes: f.makes,
    relistDays: int(f.relistDays),
  }
}

/** The API's field names, in the words the form uses. */
const FIELD_TEXT: Record<string, string> = {
  settings: 'the settings',
  margins: 'the margins',
  'margins.under': 'the lowest-price margin',
  'margins.mid': 'the middle margin',
  'margins.over': 'the highest-price margin',
  marginBreaks: 'the price breaks (whole dollars, lower one first)',
  reconTransport: 'recon and transport',
  localMiles: 'the local radius',
  localFactor: 'the local alert threshold',
  farFactor: 'the far alert threshold',
  minYear: 'the minimum model year',
  maxMiles: 'the maximum mileage',
  minPrice: 'the minimum asking price',
  relistDays: 'the relist gap',
  makes: 'the makes (pick at least one)',
}

/** Each typed field and the API field it feeds, for naming a bad value before anything is sent. */
const NUMBER_FIELDS: Array<[Exclude<keyof Form, 'makes'>, string]> = [
  ['under', 'margins.under'], ['mid', 'margins.mid'], ['over', 'margins.over'],
  ['breakLow', 'marginBreaks'], ['breakHigh', 'marginBreaks'], ['reconTransport', 'reconTransport'],
  ['localMiles', 'localMiles'], ['localFactor', 'localFactor'], ['farFactor', 'farFactor'],
  ['minYear', 'minYear'], ['maxMiles', 'maxMiles'], ['minPrice', 'minPrice'], ['relistDays', 'relistDays'],
]

/** The API field of the first blank or non-numeric input, or null when every input is a number. */
function blankField(f: Form): string | null {
  for (const [key, field] of NUMBER_FIELDS) {
    const text = f[key].replace(/[$,\s]/g, '')
    // Number('') is 0: a blank must never be sent as a zero.
    if (text === '' || !Number.isFinite(Number(text))) return field
  }
  return null
}

function Field(props: { id: keyof Form; label: string; hint?: string; unit?: string; form: Form; set: (f: Form) => void }) {
  const { id, label, hint, unit, form, set } = props
  return (
    <div className="field">
      <label htmlFor={`s-${id}`}>{label}</label>
      <div className="input-unit">
        <input
          id={`s-${id}`}
          inputMode="decimal"
          value={form[id] as string}
          onChange={(e) => set({ ...form, [id]: e.target.value })}
          aria-describedby={hint ? `s-${id}-hint` : undefined}
        />
        {unit && <span aria-hidden="true">{unit}</span>}
      </div>
      {hint && (
        <p className="hint" id={`s-${id}-hint`}>
          {hint}
        </p>
      )}
    </div>
  )
}

export function SettingsTab({ api }: { api: Api }) {
  const { data, error, loading, reload } = useLoad(() => api.getSettings(), 'settings')
  const [form, setForm] = useState<Form | null>(null)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (data) setForm(toForm(data))
  }, [data])

  if (loading && !form) return <Loading what="settings" />
  if (error && !form) return <LoadError message={error} onRetry={reload} />
  if (!form) return null

  const low = money(int(form.breakLow))
  const high = money(int(form.breakHigh))
  const fieldProps = { form, set: setForm }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    const bad = blankField(form!)
    if (bad) {
      setNote({ ok: false, text: `Check ${FIELD_TEXT[bad] ?? bad}. Enter a number.` })
      return
    }
    setSaving(true)
    setNote(null)
    try {
      setForm(toForm(await api.saveSettings(fromForm(form!))))
      setNote({ ok: true, text: 'Settings saved. New listings use them from now on.' })
    } catch (err) {
      const field = err instanceof ApiError && typeof err.body.field === 'string' ? err.body.field : null
      setNote({
        ok: false,
        text: field ? `Check ${FIELD_TEXT[field] ?? field}. The server did not accept it.` : errorText(err),
      })
    } finally {
      setSaving(false)
    }
  }

  const toggleMake = (make: string) =>
    setForm({ ...form, makes: form.makes.includes(make) ? form.makes.filter((m) => m !== make) : [...form.makes, make] })

  return (
    <section className="tab">
      <form className="settings" onSubmit={save}>
        <fieldset>
          <legend>Margin by SpecScan value</legend>
          <Field id="under" label={`Margin under ${low}`} unit="%" {...fieldProps} />
          <Field id="mid" label={`Margin between ${low} and ${high}`} unit="%" {...fieldProps} />
          <Field id="over" label={`Margin over ${high}`} unit="%" {...fieldProps} />
          <Field id="breakLow" label="Lower price break" unit="$" {...fieldProps} />
          <Field id="breakHigh" label="Upper price break" unit="$" {...fieldProps} />
          <Field
            id="reconTransport"
            label="Recon and transport"
            unit="$"
            hint="Max buy = value × (1 − margin) − this amount."
            {...fieldProps}
          />
        </fieldset>
        <fieldset>
          <legend>When to alert</legend>
          <Field id="localMiles" label="Local radius from Wilmington" unit="mi" {...fieldProps} />
          <Field
            id="localFactor"
            label="Local alert threshold"
            unit="%"
            hint="Inside the radius, alert when asking is at or below this share of max buy."
            {...fieldProps}
          />
          <Field
            id="farFactor"
            label="Far alert threshold"
            unit="%"
            hint="Outside the radius, alert when asking is at or below this share of max buy."
            {...fieldProps}
          />
          <Field id="relistDays" label="Relist gap" unit="days" hint="A car seen again after this many days away counts as a relist." {...fieldProps} />
        </fieldset>
        <fieldset>
          <legend>Which cars</legend>
          <Field id="minYear" label="Minimum model year" {...fieldProps} />
          <Field id="maxMiles" label="Maximum mileage (below)" unit="mi" {...fieldProps} />
          <Field id="minPrice" label="Minimum asking price" unit="$" {...fieldProps} />
          <div className="makes" role="group" aria-label="Makes">
            {DEFAULT_SETTINGS.makes.map((make) => (
              <label key={make} className="check">
                <input type="checkbox" checked={form.makes.includes(make)} onChange={() => toggleMake(make)} />
                {make}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="form-foot">
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save settings'}
          </button>
          {note && (
            <p className={note.ok ? 'note' : 'note note-error'} role={note.ok ? 'status' : 'alert'}>
              {note.text}
            </p>
          )}
        </div>
      </form>
    </section>
  )
}
