import { Workpool } from '@convex-dev/workpool'
import { components } from './_generated/api.js'

/**
 * The queue for calls to the email provider that may come in a burst: the
 * waitlist's contacts and the lifecycle flows' events. The provider allows
 * ten requests a second across the team, the app's own mail included: two at
 * a time stays far under it, however many wait.
 */
export const providerPool = new Workpool(components.waitlistMirror, {
  maxParallelism: 2,
  retryActionsByDefault: true,
  defaultRetryBehavior: { maxAttempts: 6, initialBackoffMs: 2000, base: 2 },
})
