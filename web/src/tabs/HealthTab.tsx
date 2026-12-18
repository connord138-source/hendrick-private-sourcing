import { useState } from 'react'
import { errorText, type Api } from '../api'
import { ago, SOURCE_NAME } from '../format'
import { LoadError, Loading } from '../Status'
import type { HealthSource } from '../types'
import { useLoad } from '../useLoad'

const ERROR_TEXT: Record<string, string> = {
  checkpoint: 'Facebook showed a security check. Clear it in the scraper browser on the home PC, then resume.',
  logged_out: 'Logged out. Sign in again in the scraper browser on the home PC, then resume.',
}

export function HealthTab({ api }: { api: Api }) {
  const { data, setData, error, loading, reload } = useLoad(() => api.getHealth(), 'health')
  const [busy, setBusy] = useState<HealthSource | null>(null)
  const [resumeError, setResumeError] = useState<string | null>(null)

  if (loading && !data) return <Loading what="health" />
  if (error && !data) return <LoadError message={error} onRetry={reload} />
  if (!data) return null

  async function resume(source: HealthSource) {
    setBusy(source)
    setResumeError(null)
    try {
      const row = await api.resume(source)
      setData((h) => h && { ...h, sources: h.sources.map((s) => (s.source === source ? row : s)) })
    } catch (err) {
      setResumeError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const { counts } = data
  return (
    <section className="tab">
      <div className="health">
        {data.sources.map((s) => (
          <div key={s.source} className={s.paused ? 'source is-paused' : 'source'}>
            <h2>
              {SOURCE_NAME[s.source]}
              {s.paused && <span className="badge badge-paused">Paused</span>}
            </h2>
            <dl className="facts">
              <div>
                <dt>Last OK</dt>
                <dd>{s.last_ok_at ? <time dateTime={s.last_ok_at}>{ago(s.last_ok_at)}</time> : 'Not yet'}</dd>
              </div>
              <div>
                <dt>Last error</dt>
                <dd>{s.last_error ? (ERROR_TEXT[s.last_error] ?? s.last_error) : 'None'}</dd>
              </div>
            </dl>
            {s.paused && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy !== null}
                onClick={() => resume(s.source)}
              >
                {busy === s.source ? 'Resuming…' : `Resume ${SOURCE_NAME[s.source]}`}
              </button>
            )}
          </div>
        ))}
      </div>
      {resumeError && (
        <p className="note note-error" role="alert">
          {resumeError}
        </p>
      )}
      <dl className="counts">
        <div>
          <dt>Waiting for a value</dt>
          <dd>{counts.pending_value}</dd>
        </div>
        <div>
          <dt>Need a VIN</dt>
          <dd>{counts.needs_vin}</dd>
        </div>
        <div>
          <dt>Valuation errors</dt>
          <dd>{counts.error}</dd>
        </div>
      </dl>
    </section>
  )
}
