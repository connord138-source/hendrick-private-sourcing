import { handleApi } from './api'
import { checkStaleSources, notifier, sendDailyDigest, sendUnsentPushes } from './alerts'
import type { Env } from './env'
import { handleIngest } from './ingest'
import { supabaseStore } from './store'
import { requeueErrorCars, valuatePending } from './valuate'

/** 12:00 UTC: 7 am Eastern in winter (EST), 8 am in summer (EDT). Must match wrangler.toml. */
export const DIGEST_CRON = '0 12 * * *'

/** Run independent cron steps side by side: one failing must not hold back the others. */
function settle(steps: Promise<unknown>[]): Promise<void> {
  return Promise.allSettled(steps).then((results) => {
    for (const r of results) {
      if (r.status === 'rejected') console.error(`cron: ${r.reason instanceof Error ? r.reason.message : r.reason}`)
    }
  })
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === 'POST' && url.pathname === '/ingest') {
      const store = supabaseStore(env)
      const now = new Date().toISOString()
      return handleIngest(request, env, store, now, { notify: notifier(store, env, now) })
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return handleApi(request, env, supabaseStore(env), new Date().toISOString())
    }
    return new Response('Not found', { status: 404 })
  },

  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const store = supabaseStore(env)
    const now = new Date().toISOString()
    if (event.cron === DIGEST_CRON) {
      // Daily: the review digest, and error cars get one more valuation try.
      ctx.waitUntil(settle([sendDailyDigest(store, env, now), requeueErrorCars(store, now)]))
      return
    }
    ctx.waitUntil(
      settle([
        valuatePending(store, env, now, { notify: notifier(store, env, now) }),
        sendUnsentPushes(store, env, now),
        checkStaleSources(store, env, now),
      ]),
    )
  },
} satisfies ExportedHandler<Env>
