import { createClient } from '@supabase/supabase-js'

/** Sign-in for the page. The page never reads tables; it only needs the access token for the Worker. */
export type Auth = {
  currentEmail(): Promise<string | null>
  getToken(): Promise<string | null>
  /** Calls back with the signed-in email (or null) whenever the session changes. Returns an unsubscribe. */
  onChange(cb: (email: string | null) => void): () => void
  /** Null on success, otherwise a message to show. */
  signIn(email: string, password: string): Promise<string | null>
  signOut(): Promise<void>
}

export function supabaseAuth(url: string, anonKey: string): Auth {
  const client = createClient(url, anonKey, { auth: { persistSession: true, autoRefreshToken: true } })
  return {
    async currentEmail() {
      const { data } = await client.auth.getSession()
      return data.session?.user.email ?? null
    },
    async getToken() {
      const { data } = await client.auth.getSession()
      return data.session?.access_token ?? null
    },
    onChange(cb) {
      const { data } = client.auth.onAuthStateChange((_event, session) => cb(session?.user.email ?? null))
      return () => data.subscription.unsubscribe()
    },
    async signIn(email, password) {
      const { error } = await client.auth.signInWithPassword({ email, password })
      if (!error) return null
      if (/invalid login/i.test(error.message)) return 'That email and password do not match.'
      if (/not confirmed/i.test(error.message)) return 'Confirm your email first, using the link Supabase sent you.'
      return error.message
    },
    async signOut() {
      await client.auth.signOut()
    },
  }
}
