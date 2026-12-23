/**
 * The billing links' one slot: the link's words, which are the app's. It
 * receives whether the session is being created, so the words can say so.
 */
export interface BillingLinkSlots {
  default: (context: { pending: boolean }) => unknown
}
