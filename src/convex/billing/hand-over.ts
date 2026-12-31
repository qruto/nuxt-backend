import { type FunctionReference, makeFunctionReference } from 'convex/server'
import { HAND_OVER_CUSTOMER_FUNCTION } from '../core/constants.js'
import { logBackend } from '../core/log.js'
import { adapterFailure } from './adapter.js'
import type { BillingContext } from './context.js'
import type { BillingCustomers } from './customers.js'
import type { BillingFreePlan, QueueCtx } from './free-plan.js'
import { BillingHttpError } from './providers/types.js'
import type { RunQueryCtx } from './types/base.js'

// A workspace that changed hands keeps its plan, its credits and its
// history: they are the workspace's. What names a person is the provider's
// customer, whose address its receipts go to. Where the provider lets that
// change (Polar, Stripe) the customer follows the owner. Dodo and Creem know
// a customer by the address, so there it stays the one who paid. The card
// stays whoever's it was, on every provider, until somebody changes it.

/** What the queued hand-over takes: the workspace, and the account it left. */
export type HandOver = { entityId: string, from: string }

/** The provider customer's part of a workspace's change of owner. */
export function createHandOver(
  { adapter, billTo, components, reads }: BillingContext,
  { profileOf }: Pick<BillingCustomers, 'profileOf'>,
  { later }: Pick<BillingFreePlan, 'later'>,
) {
  const reference = makeFunctionReference<'action', HandOver>(HAND_OVER_CUSTOMER_FUNCTION) as unknown as FunctionReference<'action', 'internal', HandOver>

  /** Queue the hand-over of a workspace that has a customer. */
  const ownerChanged = async (ctx: QueueCtx, handOver: HandOver): Promise<void> => {
    if (billTo === 'workspace' && await reads.customerId(ctx, handOver.entityId)) await later(ctx, reference, handOver)
  }

  /**
   * Put the workspace's owner of this moment on its customers in place of
   * `from`: read when the run starts, so two transfers in a row end with
   * the last owner whichever run comes first. An owner whose address nobody
   * confirmed is put on nothing. A refusal the provider would repeat is
   * logged for an operator, and any other is thrown for the queue's retry.
   */
  const handOver = async (ctx: RunQueryCtx, { entityId, from }: HandOver): Promise<void> => {
    const to = (await profileOf(ctx, entityId))?.owner
    const move = adapter.client().customers.handOver
    if (!move || !to?.emailVerified) return
    const former = await ctx.runQuery(components.backend.adapter.findOne as FunctionReference<'query', 'internal'>, { model: 'user', where: [{ field: '_id', value: from }] }) as { email?: string } | null
    for (const { provider, customerId } of await ctx.runQuery(components.backend.records.customersOf, { entityId })) {
      if (provider !== adapter.name) continue
      try {
        await move(customerId, { email: to.email, name: to.name, from: former?.email ?? null })
      }
      catch (error) {
        if (!(error instanceof BillingHttpError) || error.retryable) throw adapterFailure(error, 'customer hand-over')
        logBackend('warn', 'billing.customer_not_handed_over', `Workspace ${entityId} changed hands, and ${provider} refused to change the address of its customer ${customerId} (HTTP ${error.statusCode}): receipts still go to the former owner. Change it in the ${provider} dashboard.`)
      }
    }
  }

  return { ownerChanged, handOver }
}
