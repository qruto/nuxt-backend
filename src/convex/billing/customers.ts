import type { Auth } from 'convex/server'
import { identityOf } from '../core/caller.js'
import { adapterCall } from './adapter.js'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import { createPayers } from './payer.js'
import type { PurchaseRules } from './purchase.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { BillingEntity, EntityProfile } from './types/setup.js'
import { BILLING_MANAGER_ROLES } from '../core/constants.js'
import { backendError } from '../core/errors.js'
import { hasAnyRole } from '../core/policy.js'

// A billing entity has a customer at the provider: the provider's checkout
// makes it, naming the entity, and its first delivery links it in
// `billingCustomers`. Dodo and Creem know a customer by the address, so one
// person's customer there may pay for several entities, and a link says no
// more than that it paid once: whose it is, the address tells (payer.ts).
// Members are never seats: the customer pays, and a billing manager of the
// entity reaches its portal.

/**
 * How long a checkout that may start the owner's trial holds it. Its page
 * takes no payment after an hour: Polar's own limit, and what the adapter
 * asks of Stripe and Dodo. A hold this old was abandoned.
 */
export const TRIAL_HOLD_MS = 65 * 60 * 1000

/** The hold on Creem, which neither says when a page ends nor takes an end for one: a day. */
const TRIAL_HOLD_OPEN_MS = 24 * 60 * 60 * 1000

/** Why a portal of a customer that pays for an entity the caller does not manage is refused. */
const SHARED_CUSTOMER = 'The payment provider\'s portal also shows the billing of a workspace you do not manage. Change your plan here instead.'

/** Why a portal of a customer at somebody else's address is refused. */
const OTHER_ADDRESS = 'The payment provider\'s portal shows everything bought with one email address, and this workspace\'s purchases were made with an address you have not confirmed here. Sign in with that address, or change your plan here instead.'

/** The signed-in caller behind a provider operation, as a member of the entity's customer. */
export interface SignedIn {
  userId: string
  email: string
  /** Proven by a sign-in code: only then may the email stand for the caller. */
  emailVerified: boolean
  name?: string
}

/** The caller's own identity, read from the auth claims; `null` for a context with nobody signed in. */
async function signedInOf(ctx: { auth?: Auth }): Promise<SignedIn | null> {
  const identity = await identityOf(ctx)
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
  { billTo, components, config, adapter, reads, cache, memberRole, requireEntity, requireProviderAccess, throttle }: BillingContext,
  { requireTrustedUrl }: PurchaseRules,
) {
  const payers = createPayers({ components, config, adapter })
  const holdMs = adapter.name === 'creem' ? TRIAL_HOLD_OPEN_MS : TRIAL_HOLD_MS

  /** The provider customer the records link this entity to, or `null` before its first checkout. */
  const mappedCustomer = async (ctx: RunQueryCtx, entityId: string): Promise<string | null> =>
    await reads.customerId(ctx, entityId)

  /** A workspace entity's name, owner and owned workspaces; `null` with `billTo: 'user'` or for an id that is no workspace. */
  const profileOf = async (ctx: RunQueryCtx, entityId: string): Promise<EntityProfile | null> =>
    billTo === 'workspace' ? await ctx.runQuery(cache.entityProfile, { entityId }) : null

  /** The person whose one trial an entity's checkout spends: the workspace's owner, the user, or the caller who pays. */
  const trialOwner = async (ctx: { auth?: Auth }, entityId: string, profile: EntityProfile | null): Promise<string | null> =>
    profile?.owner?.userId ?? (billTo === 'user' ? entityId : (await signedInOf(ctx))?.userId ?? null)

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

  /** The address the caller's checkout may go out with, where the provider finds a customer by it: their account's, once confirmed, or the one the app's own `resolveEntity` names. `null` for neither. */
  const confirmedAddress = async (ctx: { auth?: Auth }, entity: BillingEntity): Promise<string | null> => {
    const caller = await signedInOf(ctx)
    const address = entity.email.toLowerCase()
    if (!address || address === caller?.email) return caller?.emailVerified && caller.email ? caller.email : null
    return config.resolveEntity ? address : null
  }

  /**
   * The provider's customer the caller may act as for the entity: their own,
   * at an address they confirmed (`own`), else one a billing manager of the
   * entity brought to it by paying from theirs. `null` before a first
   * checkout, `unconfirmed` where it was paid at an address nobody here
   * confirmed.
   * Where the provider knows a customer by the entity, the linked one.
   */
  const customerFor = async (ctx: RunQueryCtx & { auth?: Auth }, entity: BillingEntity): Promise<{ customerId: string, own: boolean, address: string | null } | 'unconfirmed' | null> => {
    const linked = await reads.customerId(ctx, entity.id)
    if (!linked) return null
    if (!payers.byAddress) return { customerId: linked, own: false, address: null }
    const caller = await signedInOf(ctx)
    const vouched = await confirmedAddress(ctx, entity)
    let brought: { customerId: string, own: boolean, address: string } | null = null
    for (const { provider, customerId } of await ctx.runQuery(components.backend.records.customersOf, { entityId: entity.id })) {
      if (provider !== adapter.name) continue
      const address = await payers.addressOf(customerId)
      if (!address) continue
      if (caller?.emailVerified && caller.email === address) return { customerId, own: true, address }
      if (!brought && (address === vouched || (await payers.payerAt(ctx, entity.id, customerId, address))?.paid)) brought = { customerId, own: false, address }
    }
    return brought ?? 'unconfirmed'
  }

  /**
   * Who a checkout is opened for at the provider: the customer the entity
   * has there ({@link customerFor}), and the address it makes one by. Where
   * the provider finds a customer by the address, a `prefilled` one is left
   * out: it proves nothing, and would file the purchase under its owner's.
   */
  const buyerOf = async (ctx: RunQueryCtx & { auth?: Auth }, entity: BillingEntity, prefilled?: string): Promise<{ customerId: string | null, email: string }> => {
    const customer = await customerFor(ctx, entity)
    return {
      customerId: customer && customer !== 'unconfirmed' ? customer.customerId : null,
      email: payers.byAddress ? await confirmedAddress(ctx, entity) ?? '' : prefilled || entity.email || '',
    }
  }

  /**
   * Refuse a portal whose customer also pays for an entity the caller does
   * not manage. A link of an entity where nobody confirmed the customer's
   * `address` doesn't count: whoever types another person's address at a
   * checkout is linked to that person's customer, and must not close it.
   */
  const requireWholeCustomer = async (ctx: RunQueryCtx & { auth?: Auth }, entityId: string, customerId: string, address: string | null): Promise<void> => {
    const others = (await ctx.runQuery(components.backend.records.customerEntities, { provider: adapter.name, customerId })).filter(link => link.entityId !== entityId)
    const callerId = others.length > 0 ? (await signedInOf(ctx))?.userId : undefined
    for (const other of others) {
      const manages = other.entityId === callerId || (other.kind === 'workspace' && callerId !== undefined && hasAnyRole(await memberRole(ctx, callerId, other.entityId) ?? '', BILLING_MANAGER_ROLES))
      const shares = !address || config.resolveEntity || await payers.payerAt(ctx, other.entityId, customerId, address)
      if (!manages && shares) throw backendError('forbidden', { reason: 'not_billing_manager', message: SHARED_CUSTOMER }, `[nuxt-backend] ${SHARED_CUSTOMER}`)
    }
  }

  /**
   * A customer-portal session for the caller's billing entity, the
   * provider's own portal for the customer its checkout made. Only a
   * billing manager (the workspace's owner or an admin, read fresh) gets
   * one, in person: another member is refused (`forbidden`, reason
   * `not_billing_manager`), and so is an impersonating administrator. A
   * portal shows all its customer pays for, and Dodo and Creem know one by
   * the address: it opens for whoever confirmed that address, and for the
   * entity's other managers once its person paid for the entity, and only if
   * they manage every entity it pays for. Anyone else is refused the same
   * way. An
   * entity that never paid has no customer yet (`not_ready`, reason
   * `no_customer`).
   */
  const portal = async (ctx: RunWriteCtx & { auth?: Auth }, options: { returnUrl?: string } = {}): Promise<{ url: string }> => {
    const entity = await requireEntity(ctx, BILLING_ACCESS.portal)
    const { id: userId } = entity
    requireProviderAccess('portal session')
    requireTrustedUrl(options.returnUrl, 'returnUrl')
    await throttle(ctx, userId, 'portal sessions')
    const customer = await customerFor(ctx, entity)
    if (!customer) {
      throw backendError('not_ready', { reason: 'no_customer' }, '[nuxt-backend] No billing customer yet — the portal opens after a first checkout.')
    }
    if (customer === 'unconfirmed') throw backendError('forbidden', { reason: 'not_billing_manager', message: OTHER_ADDRESS }, `[nuxt-backend] ${OTHER_ADDRESS}`)
    const { customerId } = customer
    if (!customer.own) await requireWholeCustomer(ctx, userId, customerId, customer.address)
    return await adapterCall('portal session', () => adapter.client().createPortal(customerId, options.returnUrl ? { returnUrl: options.returnUrl } : {}))
  }

  return { mappedCustomer, buyerOf, profileOf, trialAllowed, trialLeft, recordTrial, portal }
}

/** The customer functions of one billing instance. */
export type BillingCustomers = ReturnType<typeof createCustomers>
