import type { Policy } from './types'

/** What the packaged rate limits deploy (index.ts, `POLICIES`). */
export const limitsPolicies: Record<string, Policy> = {
  // What the caller has left of one limit. The key is the caller's own
  // account or billing entity, worked out on the server: there is no id to pass.
  'backend:getRateLimit': { access: 'authed' },
}
