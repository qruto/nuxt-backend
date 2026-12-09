import type { Policy } from './types'

/** What the scaffold's `webhooks.ts` exports (index.ts, `POLICIES`). */
export const webhooksPolicies: Record<string, Policy> = {
  // webhooks.ts: the delivery log is deployment-wide, and a replay changes
  // state as the first delivery did: an administrator's, in person.
  'webhooks:getWebhookDeliveries': { access: 'admin', impersonation: 'refused' },
  'webhooks:replayWebhookDelivery': { access: 'admin', impersonation: 'refused', recentSignIn: true },
}
