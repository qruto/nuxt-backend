import type { Auth, FunctionReference } from 'convex/server'
import { backendError } from '../core/errors.js'
import type { CallerRule } from '../core/policy.js'
import type { PackagedBuilders } from '../core/packaged.js'
import type { BillingContext } from './context.js'
import type { BillingCustomers } from './customers.js'
import type { CatalogDiscounts, KeyedDiscount } from './discounts.js'
import { giftCaller } from './gift-access.js'
import { BILLING_PROVIDER_NAMES } from './providers/types.js'
import type { BillingPasses } from './passes.js'
import type { PurchaseRules } from './purchase.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'

// What the referral program asks of billing: the rewards it grants and
// the facts it checks, all against the provider through the billing
// instance, so the program holds no provider client of its own. Billing
// registers this kit for its instance (`BILLING_REWARDS`), and
// the referral program finds it there.

/** A person who is paid out: the account, and the address its billing customer carries. */
export interface RewardRecipient {
  userId: string
  entityId: string
  email: string
}

/** What the referral program asks of the billing instance it was given. */
export interface BillingRewards {
  billTo: 'workspace' | 'user'
  /** Whether the app set its own `billing.resolveEntity`, which hides a person's own billing entity: a referrer's reward has nowhere to land. */
  customEntity: boolean
  /** A catalog discount by its key. */
  discount: (key: string) => KeyedDiscount | undefined
  /** Whether the catalog sells a credit pack under this key. */
  hasPack: (ctx: RunQueryCtx, key: string) => Promise<boolean>
  /** A credit pack's name as the catalog sells it; its key when the product has not synced. */
  packName: (ctx: RunQueryCtx, key: string) => Promise<string>
  /** The signed-in caller: refused when nobody is, when banned, or when the rule refuses the session. */
  caller: (ctx: RunQueryCtx & { auth: Auth }, what: string, rule: CallerRule) => Promise<{ userId: string, email: string, name?: string }>
  /** Billing's builders: the referral functions check their policies through the same administrators list and limits. */
  fn: PackagedBuilders
  /** The billing entity that owns an order's customer: the workspace's owner, or the account itself. */
  ownerOf: (ctx: RunQueryCtx, entityId: string) => Promise<string | null>
  /** Where a person's rewards land: their own billing entity (their personal workspace, else one they own, or the account itself) and the address it is billed to. `null` for an account that is gone or banned, `no_workspace` for one that owns none now. */
  recipientOf: (ctx: RunQueryCtx, userId: string) => Promise<RewardRecipient | 'no_workspace' | null>
  /** Whether an order is paid and has no refund against it, by the records. */
  orderIsSound: (ctx: RunQueryCtx, orderId: string) => Promise<boolean>
  /** Grant a credit pack's credits at no cost, from the ledger, once per referral. */
  grantPack: (ctx: RunWriteCtx, input: { referralId: string, to: RewardRecipient, pack: string }) => Promise<void>
  /** Grant free months of a plan (see `passes.rewardMonths`); `waitUntil` when the workspace can't take them yet. */
  grantMonths: (ctx: RunWriteCtx, input: { referralId: string, to: RewardRecipient, months: number, plan?: string }) => Promise<'pass' | { waitUntil: number }>
}

/** The billing instances' reward kits, by instance. */
export const BILLING_REWARDS = new WeakMap<object, BillingRewards>()

/**
 * The kit of one billing instance.
 */
export function createRewards(
  context: BillingContext,
  { profileOf }: Pick<BillingCustomers, 'profileOf'>,
  { requirePack }: Pick<PurchaseRules, 'requirePack'>,
  discounts: CatalogDiscounts,
  passes: Pick<BillingPasses, 'rewardMonths'>,
): BillingRewards {
  const { components, config, billTo, adapter, reads, caller, fn } = context
  const findOne = components.backend.adapter.findOne as FunctionReference<'query', 'internal'>

  const ownerOf: BillingRewards['ownerOf'] = async (ctx, entityId) => {
    if (billTo === 'user') return entityId
    return (await profileOf(ctx, entityId))?.owner?.userId ?? null
  }

  const recipientOf: BillingRewards['recipientOf'] = async (ctx, userId) => {
    if (config.resolveEntity) {
      throw backendError('not_ready', { reason: 'custom_entity' }, '[nuxt-backend] referral rewards go to the person\'s own billing entity, which an app\'s own `resolveEntity` hides from the program. Drop `resolveEntity`, or grant the reward in your own code.')
    }
    const user = await ctx.runQuery(findOne, { model: 'user', where: [{ field: '_id', value: userId }] }) as { email?: string, banned?: boolean | null, banExpires?: number | null } | null
    // A ban that ran out counts as lifted, though the account keeps its mark until the next sign-in.
    if (!user?.email || (user.banned && !(user.banExpires && user.banExpires <= Date.now()))) return null
    if (billTo === 'user') return { userId, entityId: userId, email: user.email.toLowerCase() }
    const entityId = await ctx.runQuery(components.backend.gifts.personalEntity, { userId, orOwned: true })
    return entityId ? { userId, entityId, email: user.email.toLowerCase() } : 'no_workspace'
  }

  const orderIsSound: BillingRewards['orderIsSound'] = async (ctx, orderId) => {
    // An order paid before the app changed its provider is held under the former one.
    for (const provider of [adapter.name, ...BILLING_PROVIDER_NAMES.filter(name => name !== adapter.name)]) {
      const order = await ctx.runQuery(components.backend.records.orderOf, { provider, orderId })
      if (order) return order.status === 'paid' && order.refundedAmount === 0
    }
    return false
  }

  const grantPack: BillingRewards['grantPack'] = async (ctx, { referralId, to, pack }) => {
    // A pack is the ledger's to grant, once under the referral's key: nothing is asked of the provider.
    const credits = adapter.catalog.packs?.[pack]?.credits
    if (!credits) throw backendError('not_ready', { reason: 'no_catalog' }, `[nuxt-backend] referral reward: the catalog has no credit pack ${pack}.`)
    await ctx.runMutation(components.backend.ledger.grantCredits, { userId: to.entityId, meterId: credits.meter, amount: credits.units, externalId: `referral:${referralId}`, source: 'pack', rollover: credits.rollover ?? true })
  }

  return {
    billTo,
    customEntity: Boolean(config.resolveEntity),
    discount: key => discounts.discountOf(key),
    hasPack: async (ctx, key) => {
      try {
        await requirePack(ctx, key)
        return true
      }
      catch {
        return false
      }
    },
    packName: async (ctx, key) => {
      try {
        const product = await reads.product(ctx, await requirePack(ctx, key))
        return product?.name ?? key
      }
      catch {
        return key
      }
    },
    caller: async (ctx, what, rule) => {
      const found = await giftCaller(ctx, what, rule, caller)
      return { userId: found.userId, email: found.email, ...(found.name ? { name: found.name } : {}) }
    },
    fn,
    ownerOf,
    recipientOf,
    orderIsSound,
    grantPack,
    grantMonths: (ctx, { referralId, to, months, plan }) => {
      return passes.rewardMonths(ctx, { rewardId: referralId, userId: to.userId, entityId: to.entityId, months, ...(plan ? { plan } : {}) })
    },
  }
}
