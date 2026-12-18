import type { Env } from './env'
import { handleIngest } from './ingest'
import { supabaseStore } from './store'
import { valuatePending } from './valuate'

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === 'POST' && url.pathname === '/ingest') {
      return handleIngest(request, env, supabaseStore(env), new Date().toISOString())
    }
    return new Response('Not found', { status: 404 })
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(valuatePending(supabaseStore(env), env, new Date().toISOString()))
  },
} satisfies ExportedHandler<Env>
