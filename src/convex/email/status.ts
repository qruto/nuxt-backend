import type { vStatus as vProviderStatus } from '@convex-dev/resend'
import { type Infer, v } from 'convex/values'

/**
 * Where a send stands: the provider component's own states, spelled out.
 * Its module cannot be imported for them: it brings the provider's webhook
 * library into every function that reads a status. The type check fails
 * when it adds or drops one.
 */
const vStatus = v.union(
  v.literal('waiting'),
  v.literal('queued'),
  v.literal('cancelled'),
  v.literal('sent'),
  v.literal('delivered'),
  v.literal('delivery_delayed'),
  v.literal('bounced'),
  v.literal('failed'),
) satisfies typeof vProviderStatus

/** Where a send stands: see {@link deliveryFields}. */
export type DeliveryStatus = Infer<typeof vStatus>

/**
 * A sent email's delivery state, field by field: what the component's
 * `email.status` answers and `email.get` includes, and what `getEmailStatus`
 * returns. Picked rather than passed through from the provider component,
 * so a field it adds later cannot break these return validators.
 */
export const deliveryFields = {
  status: vStatus,
  errorMessage: v.union(v.string(), v.null()),
  bounced: v.boolean(),
  complained: v.boolean(),
  failed: v.boolean(),
  deliveryDelayed: v.boolean(),
  opened: v.boolean(),
  clicked: v.boolean(),
}

/** A sent email's delivery state, or `null` for an id the provider does not know. */
export const vEmailStatus = v.union(v.object(deliveryFields), v.null())
