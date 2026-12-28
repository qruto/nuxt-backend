import type { Auth } from 'convex/server'
import { adapterCall } from './adapter.js'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import type { PurchaseRules } from './purchase.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { EntityProfile } from './types/setup.js'
import { BILLING_MANAGER_ROLES } from '../core/constants.js'
import { backendError } from '../core/errors.js'
import { hasAnyRole } from '../core/policy.js'

// A billing entity has a customer at the provider: the provider's checkout
// makes it, naming the entity, and its first delivery links it in
// `billingCustomers`. Dodo and Creem know a customer by the address, so one
// person's customer there may pay for several entities. Members are never
// seats: the customer pays, and a billing manager of the entity reaches its
// portal.

/**
 * How long a checkout that may start the owner's trial holds it. Its page
 * takes no payment after an hour: Polar's own limit, and what the adapter
 * asks of Stripe and Dodo. A hold this old was abandoned.
 */
const TRIAL_HOLD_MS = 65 * 60 * 1000

/** The hold on Creem, which neither says when a page ends nor takes an end for one: a day. */
const TRIAL_HOLD_OPEN_MS = 24 * 60 * 60 * 1000

/** Why a portal of a customer that pays for an entity the caller does not manage is refused. */
const SHARED_CUSTOMER = 'The payment provider\'s portal also shows the billing of a workspace you do not manage. Change your plan here instead.'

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
  { billTo, components, adapter, reads, cache, memberRole, requireEntity, requireProviderAccess, throttle }: BillingContext,
  { requireTrustedUrl }: PurchaseRules,
) {
  const holdMs = adapter.name === 'creem' ? TRIAL_HOLD_OPEN_MS : TRIAL_HOLD_MS

  /** The provider customer the records link this entity to, or `null` before its first checkout. */
  const mappedCustomer = async (ctx: RunQueryCtx, entityId: string): Promise<string | null> =>
    await reads.customerId(ctx, entityId)

  /** A workspace entity's name, owner and owned workspaces; `null` with `billTo: 'user'` or for an id that is no workspace. */
  const profileOf = async (ctx: RunQueryCtx, entityId: string): Promise<EntityProfile | null> =>
    billTo === 'workspace' ? await ctx.runQuery(cache.entityProfile, { entityId }) : null

  /** The person whose one trial an entity's checkout spends: the workspace's owner, the user, or the caller who pays. */
  const trialOwner = async (ctx: { auth?: Auth }, entityId: string, profile: EntityProfile | null): Promise<string | null> =>
    profile?.owner?.userId ?? (billTo === 'user' ? entityId : (await callerOf(ctx))?.userId ?? null)

  /** Whether a trial ran on a subscription of any workspace the entity's owner owns: one that never started names none (http.ts `trialEndOf`). */
  const trialRan = async (ctx: RunQueryCtx, entityId: string, profile: EntityProfile | null): Promise<boolean> => {
    for (const id of profile?.ownedEntityIds ?? [entityId]) {
      const subscriptions = await reads.subscriptions(ctx, id)
      if (subscriptions.some(subscription => subscription.trialEnd !== null)) return true
    }
    return false
  }

  /**
   * Whether a checkout for this entity may offer a trial: one trial per
   * owner, across every workspace they own and whatever becomes of them. No
   * when a trial ran on a workspace the owner owns, or when the
   * component records a trial of theirs (kept by their user id, so deleting
   * or handing over the trialed workspace changes nothing). A yes for a
   * checkout that `offers` a trial holds it for this entity in the same
   * transaction, so two first checkouts of the owner's workspaces at once
   * can't both start one.
   */
  const trialAllowed = async (ctx: RunWriteCtx & { auth?: Auth }, entityId: string, profile: EntityProfile | null, offers: boolean): Promise<boolean> => {
    if (await trialRan(ctx, entityId, profile)) return false
    // A checkout that offers no trial has none to hold.
    const owner = offers ? await trialOwner(ctx, entityId, profile) : null
    if (!owner) return true
    return await ctx.runMutation(cache.claimTrial, { ownerUserId: owner, entityId, holdMs })
  }

  /** What {@link trialAllowed} would say of a checkout that offers a trial, read for a page: it holds nothing. */
  const trialLeft = async (ctx: RunQueryCtx & { auth?: Auth }, entityId: string): Promise<boolean> => {
    const profile = await profileOf(ctx, entityId)
    if (await trialRan(ctx, entityId, profile)) return false
    const owner = await trialOwner(ctx, entityId, profile)
    return !owner || await ctx.runQuery(cache.trialLeft, { ownerUserId: owner, entityId, holdMs })
  }

  /** Record that an entity's subscription started its owner's trial, from a webhook. `false` when the owner's one trial was another's: this one is extra. */
  const recordTrial = async (ctx: RunWriteCtx, entityId: string, started: { subscriptionId: string, productId: string, startedAt: number }): Promise<boolean> => {
    const owner = billTo === 'user' ? entityId : (await profileOf(ctx, entityId))?.owner?.userId
    return !owner || await ctx.runMutation(cache.markTrialUsed, { ownerUserId: owner, entityId, ...started })
  }

  /** Refuse a portal whose customer also pays for an entity the caller does not manage: whoever types another person's address at a Creem checkout shares that person's customer. */
  const requireWholeCustomer = async (ctx: RunQueryCtx & { auth?: Auth }, entityId: string, customerId: string): Promise<void> => {
    const others = (await ctx.runQuery(components.backend.records.customerEntities, { provider: adapter.name, customerId })).filter(link => link.entityId !== entityId)
    const callerId = others.length > 0 ? (await callerOf(ctx))?.userId : undefined
    for (const other of others) {
      const manages = other.entityId === callerId || (other.kind === 'workspace' && callerId !== undefined && hasAnyRole(await memberRole(ctx, callerId, other.entityId) ?? '', BILLING_MANAGER_ROLES))
      if (!manages) throw backendError('forbidden', { reason: 'not_billing_manager', message: SHARED_CUSTOMER }, `[nuxt-backend] ${SHARED_CUSTOMER}`)
    }
  }

  /**
   * A customer-portal session for the caller's billing entity, the
   * provider's own portal for the customer its checkout made. Only a
   * billing manager (the workspace's owner or an admin, read fresh) gets
   * one, in person: another member is refused (`forbidden`, reason
   * `not_billing_manager`), and so is an impersonating administrator. A
   * portal shows all its customer pays for, so where that is another entity
   * too (Dodo, Creem), the caller manages that one's billing as well, or is
   * refused the same way. An
   * entity that never paid has no customer yet (`not_ready`, reason
   * `no_customer`).
   */
  const portal = async (ctx: RunWriteCtx & { auth?: Auth }, options: { returnUrl?: string } = {}): Promise<{ url: string }> => {
    const { id: userId } = await requireEntity(ctx, BILLING_ACCESS.portal)
    requireProviderAccess('portal session')
    requireTrustedUrl(options.returnUrl, 'returnUrl')
    await throttle(ctx, userId, 'portal sessions')
    const customerId = await reads.customerId(ctx, userId)
    if (!customerId) {
      throw backendError('not_ready', { reason: 'no_customer' }, '[nuxt-backend] No billing customer yet — the portal opens after a first checkout.')
    }
    await requireWholeCustomer(ctx, userId, customerId)
    return await adapterCall('portal session', () => adapter.client().createPortal(customerId, options.returnUrl ? { returnUrl: options.returnUrl } : {}))
  }

  return { mappedCustomer, profileOf, trialAllowed, trialLeft, recordTrial, portal }
}

/** The customer functions of one billing instance. */
export type BillingCustomers = ReturnType<typeof createCustomers>
