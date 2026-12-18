import { notifier, sendDailyDigest, sendUnsentPushes } from './alerts'
import type { Env } from './env'
import { handleIngest } from './ingest'
import { supabaseStore } from './store'
import { valuatePending } from './valuate'

/** 12:00 UTC = 7 am Eastern (standard time). Must match wrangler.toml. */
export const DIGEST_CRON = '0 12 * * *'

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === 'POST' && url.pathname === '/ingest') {
      const store = supabaseStore(env)
      const now = new Date().toISOString()
      return handleIngest(request, env, store, now, { notify: notifier(store, env, now) })
    }
    return new Response('Not found', { status: 404 })
  },

  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const store = supabaseStore(env)
    const now = new Date().toISOString()
    if (event.cron === DIGEST_CRON) {
      ctx.waitUntil(sendDailyDigest(store, env, now))
      return
    }
    ctx.waitUntil(
      (async () => {
        await valuatePending(store, env, now, { notify: notifier(store, env, now) })
        await sendUnsentPushes(store, env, now)
      })(),
    )
  },
} satisfies ExportedHandler<Env>
