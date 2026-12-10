import { vStatus } from '@convex-dev/resend'
import { v } from 'convex/values'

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
