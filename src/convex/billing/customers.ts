import type { Auth } from 'convex/server'
import { adapterCall } from './adapter.js'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import type { PurchaseRules } from './purchase.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { EntityProfile } from './types/setup.js'
import { backendError } from '../core/errors.js'

// One provider customer per billing entity: the provider's checkout makes
// it, with the entity's id as its external id, and its first delivery links
// it in `billingCustomers`. Members are never seats: the customer pays, and
// a billing manager of the entity reaches its portal.

/**
 * How long a checkout that may start the owner's trial holds it: a provider
 * checkout session expires within it, so a hold this old was abandoned.
 */
const TRIAL_HOLD_MS = 60 * 60 * 1000

/** The signed-in caller behind a provider operation, as a member of the entity's customer. */
export interface Caller {
  userId: string
  email: string
  /** Proven by a sign-in code: only then may the email stand for the caller. */
  emailVerified: boolean
  name?: string
}

/** The caller's own identity, read from the auth claims; `null` for a context with nobody signed in. */
async function callerOf(ctx: { auth?: Auth }): Promise<Caller | null> {
  const identity = await ctx.auth?.getUserIdentity()
  if (!identity) return null
  const claims = identity as unknown as Record<string, unknown>
  return {
    userId: identity.subject,
    email: typeof claims.email === 'string' ? claims.email.toLowerCase() : '',
    emailVerified: claims.emailVerified === true,
    ...(typeof claims.name === 'string' && claims.name ? { name: claims.name } : {}),
  }
}

/** Read the customer of each billing entity, keep its owner's one trial, open its portal. */
export function createCustomers(
  { billTo, adapter, reads, cache, requireEntity, requireProviderAccess, throttle }: BillingContext,
  { requireTrustedUrl }: PurchaseRules,
) {
  /** The provider customer the records link this entity to, or `null` before its first checkout. */
  const mappedCustomer = async (ctx: RunQueryCtx, entityId: string): Promise<string | null> =>
    await reads.customerId(ctx, entityId)

  /** A workspace entity's name, owner and owned workspaces; `null` with `billTo: 'user'` or for an id that is no workspace. */
  const profileOf = async (ctx: RunQueryCtx, entityId: string): Promise<EntityProfile | null> =>
    billTo === 'workspace' ? await ctx.runQuery(cache.entityProfile, { entityId }) : null

  /** The person whose one trial an entity's checkout spends: the workspace's owner, the user, or the caller who pays. */
  const trialOwner = async (ctx: { auth?: Auth }, entityId: string, profile: EntityProfile | null): Promise<string | null> =>
    profile?.owner?.userId ?? (billTo === 'user' ? entityId : (await callerOf(ctx))?.userId ?? null)

  /**
   * Whether a checkout for this entity may offer a trial: one trial per
   * owner, across every workspace they own and whatever becomes of them. No
   * when a subscription of a workspace the owner owns had one, or when the
   * component records a trial of theirs (kept by their user id, so deleting
   * or handing over the trialed workspace changes nothing). A yes for a
   * checkout that `offers` a trial holds it for this entity in the same
   * transaction, so two first checkouts of the owner's workspaces at once
   * can't both start one.
   */
  const trialAllowed = async (ctx: RunWriteCtx & { auth?: Auth }, entityId: string, profile: EntityProfile | null, offers: boolean): Promise<boolean> => {
    for (const id of profile?.ownedEntityIds ?? [entityId]) {
      const subscriptions = await reads.subscriptions(ctx, id)
      if (subscriptions.some(subscription => subscription.trialStart != null)) return false
    }
    // A checkout that offers no trial has none to hold.
    const owner = offers ? await trialOwner(ctx, entityId, profile) : null
    if (!owner) return true
    return await ctx.runMutation(cache.claimTrial, { ownerUserId: owner, entityId, holdMs: TRIAL_HOLD_MS })
  }

  /** Record that an entity's subscription started its owner's trial, from a webhook. */
  const recordTrial = async (ctx: RunWriteCtx, entityId: string): Promise<void> => {
    const owner = billTo === 'user' ? entityId : (await profileOf(ctx, entityId))?.owner?.userId
    if (owner) await ctx.runMutation(cache.markTrialUsed, { ownerUserId: owner, entityId })
  }

  /**
   * A customer-portal session for the caller's billing entity, the
   * provider's own portal for the customer its checkout made. Only a
   * billing manager (the workspace's owner or an admin, read fresh) gets
   * one, in person: another member is refused (`forbidden`, reason
   * `not_billing_manager`), and so is an impersonating administrator. An
   * entity that never paid has no customer yet (`not_ready`, reason
   * `no_customer`).
   */
  const portal = async (ctx: RunWriteCtx & { auth?: Auth }, options: { returnUrl?: string } = {}): Promise<{ url: string }> => {
    const { userId } = await requireEntity(ctx, BILLING_ACCESS.portal)
    requireProviderAccess('portal session')
    requireTrustedUrl(options.returnUrl, 'returnUrl')
    await throttle(ctx, userId, 'portal sessions')
    const customerId = await reads.customerId(ctx, userId)
    if (!customerId) {
      throw backendError('not_ready', { reason: 'no_customer' }, '[nuxt-backend] No billing customer yet — the portal opens after a first checkout.')
    }
    return await adapterCall('portal session', () => adapter.client().createPortal(customerId, options.returnUrl ? { returnUrl: options.returnUrl } : {}))
  }

  return { mappedCustomer, profileOf, trialAllowed, recordTrial, portal }
}

/** The customer functions of one `setupBilling` call. */
export type BillingCustomers = ReturnType<typeof createCustomers>
