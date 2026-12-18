import type { Env } from './env'

/** JSON response. */
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

/** Constant-time string compare (the length may leak, the content does not). */
export function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  if (x.length !== y.length) return false
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

/** True when the request carries the scraper's ingest key. */
export function hasIngestKey(request: Request, env: Pick<Env, 'INGEST_KEY'>): boolean {
  const key = request.headers.get('X-Ingest-Key')
  return Boolean(env.INGEST_KEY) && key !== null && safeEqual(key, env.INGEST_KEY)
}

/** CORS headers for every /api response: the page is served from PAGE_URL's origin. */
export function corsHeaders(env: Pick<Env, 'PAGE_URL'>): Record<string, string> {
  let origin = env.PAGE_URL
  try {
    origin = new URL(env.PAGE_URL).origin
  } catch {
    // An unfilled placeholder; send it as is.
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, PUT, PATCH, POST, OPTIONS',
  }
}

/** Copy of `res` with the CORS headers added. */
export function withCors(res: Response, env: Pick<Env, 'PAGE_URL'>): Response {
  const out = new Response(res.body, res)
  for (const [k, v] of Object.entries(corsHeaders(env))) out.headers.set(k, v)
  return out
}

type AuthEnv = Pick<Env, 'SUPABASE_URL' | 'SUPABASE_ANON_KEY' | 'ALLOWED_EMAILS'>

/**
 * Check the page's Supabase access token by asking Supabase Auth for its user, then that the
 * user's email is allowed and confirmed. Null when allowed; otherwise the 401 / 403 response. Caches nothing.
 */
export async function requireUser(request: Request, env: AuthEnv, fetchFn: typeof fetch): Promise<Response | null> {
  const header = request.headers.get('Authorization') ?? ''
  const match = /^Bearer\s+(\S+)$/i.exec(header)
  if (!match) return json({ error: 'unauthorized' }, 401)

  let user: { email?: unknown; email_confirmed_at?: unknown } | null
  try {
    const res = await fetchFn(`${env.SUPABASE_URL}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${match[1]}`, apikey: env.SUPABASE_ANON_KEY },
    })
    if (res.status !== 200) return json({ error: 'unauthorized' }, 401)
    user = (await res.json()) as typeof user
  } catch (e) {
    console.error(`auth: Supabase user check failed: ${e instanceof Error ? e.message : e}`)
    return json({ error: 'unauthorized' }, 401)
  }

  const allowed = (env.ALLOWED_EMAILS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  const email = user?.email
  if (typeof email !== 'string' || !allowed.includes(email.toLowerCase())) return json({ error: 'forbidden' }, 403)
  // An unconfirmed address proves nothing about who signed up with it.
  if (!user?.email_confirmed_at) return json({ error: 'forbidden' }, 403)
  return null
}
