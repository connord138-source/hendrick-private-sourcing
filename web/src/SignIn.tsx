import { useState } from 'react'
import type { Auth } from './auth'

export function SignIn({ auth }: { auth: Auth }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const msg = await auth.signIn(email.trim(), password).catch(() => "Can't reach sign-in. Check your connection.")
    if (msg) {
      setError(msg)
      setBusy(false)
    }
  }

  return (
    <main className="signin">
      <form onSubmit={submit}>
        <p className="wordmark wordmark-dark">
          <span>Hendrick</span> Private sourcing
        </p>
        <h1>Sign in</h1>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        {error && (
          <p className="note note-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </main>
  )
}
