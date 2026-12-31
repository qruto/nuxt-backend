import { createFunctionHandle, type FunctionReference, makeFunctionReference } from 'convex/server'
import { addressDigest, mailboxOf } from '../access/waitlist/rules.js'
import { teamAddresses } from '../core/address.js'
import { RUN_BILLING_EFFECTS_FUNCTION } from '../core/constants.js'
import { canReceive, readEnv } from '../core/delivery.js'
import { backendError } from '../core/errors.js'
import { verifyHuman } from '../core/functions.js'
import { logBackend } from '../core/log.js'
import { clip } from '../core/text.js'
import type { BillingContext } from './context.js'
import type { BillingFreePlan } from './free-plan.js'
import type { PendingEffect } from './pipeline/effects.js'
import type { BillingSubscription } from './reads.js'
import { isHeld } from './reads.js'
import type { BillingSubscriptions } from './subscriptions.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { CancellationLeft, CancellationRequest } from './types/lifecycle.js'

// The cancel page (`billing.lifecycle.cancelPage`, § 312k BGB): a consumer
// cancels without signing in, so the declaration names the plan by the
// address on the account and anyone who knows an address could send one.
// Hence: the plan only ever ends with its period, which its owner can undo;
// the confirmation goes to that address and nowhere else; and the answer is
// the same whether the address has an account or not. The declaration is
// kept before anything is done with it, and the billing outbox does the
// rest: the plan, the confirmation, the team, the activity trail, each step
// tried again until it went through.

/** The longest each field may be. */
const MAX = { name: 200, contract: 200, reason: 1000 } as const

/** How often the provider is asked to end the plan before the confirmation goes out without it: about three minutes. */
const PROVIDER_TRIES = 3

/** A cancellation as the component keeps it. */
type Cancellation = NonNullable<BillingContext['components']['backend']['cancellations']['get']['_returnType']>

/** What became of one: noted on its row, and told to the person and the team. */
interface Outcome { userId?: string, entityId?: string, subscriptionId?: string, productId?: string, scheduled?: boolean, endsAt?: number, left?: CancellationLeft }

/** What the cancel page asks of the rest of the billing. */
export interface CancellationKit {
  subscriptions: Pick<BillingSubscriptions, 'endWithPeriod'>
  freePlan: Pick<BillingFreePlan, 'isFreeProduct'>
  /** A product's name as the app sells it. */
  nameOf: (ctx: RunQueryCtx, productId: string) => Promise<string>
  /** Where a plan is managed: the `settings` page's path. */
  settingsPath: string
}

const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toJSON()?.startsWith(value) === true

/** One field a person typed, trimmed: refused when it is empty or too long. */
function field(name: keyof typeof MAX, value: string | undefined): string {
  const typed = value?.trim() ?? ''
  if (!typed) throw backendError('invalid_input', { field: name }, `[nuxt-backend] requestCancellation: \`${name}\` is required.`)
  if (typed.length > MAX[name]) throw backendError('invalid_input', { field: name, reason: 'too_long' }, `[nuxt-backend] requestCancellation: \`${name}\` is at most ${MAX[name]} characters.`)
  return typed
}

/** The declaration as the page sent it, checked, and shaped as the component keeps it. */
function checked({ kind, reason, name, email, contract, endsOn, locale }: CancellationRequest) {
  const address = email.trim().toLowerCase()
  if (!canReceive(address)) throw backendError('invalid_input', { field: 'email' }, '[nuxt-backend] requestCancellation: that is not an email address.')
  if (endsOn !== undefined && !isDate(endsOn)) throw backendError('invalid_input', { field: 'endsOn' }, '[nuxt-backend] requestCancellation: `endsOn` is a date such as `2027-01-31`.')
  const language = clip(locale?.trim() ?? '', 35)
  return {
    kind,
    name: field('name', name),
    email: address,
    contract: field('contract', contract),
    ...(kind === 'cause' ? { reason: field('reason', reason) } : {}),
    ...(endsOn === undefined ? {} : { endsOn }),
    ...(language ? { locale: language } : {}),
  }
}

/** The cancel page of one billing instance. */
export function createCancellations(
  { components, config, billTo, adapter, reads, managesBilling, recordEvent }: BillingContext,
  { subscriptions, freePlan, nameOf, settingsPath }: CancellationKit,
) {
  const option = config.lifecycle?.cancelPage
  const notify = teamAddresses(typeof option === 'object' ? option.notify : undefined, 'defineBackend({ billing: { lifecycle: { cancelPage } } }): `notify`')
  const { cancellations, adapter: rows } = components.backend

  /** Spend the page's limits: the mailbox's (`me+1@` is `me@`), then the whole deployment's. */
  const throttle = async (ctx: RunWriteCtx, address: string): Promise<void> => {
    if (!config.rateLimiter) return
    await config.rateLimiter.limit(ctx, 'cancellation', { key: await addressDigest(mailboxOf(address)), throws: true })
    await config.rateLimiter.limit(ctx, 'cancellationGlobal', { throws: true })
  }

  /** Take a declaration in: checked, kept, and handed to the outbox, which starts on it at once. Says when it came, and nothing about the address. */
  const request = async (ctx: RunWriteCtx, input: CancellationRequest): Promise<{ receivedAt: number }> => {
    if (!option) throw backendError('unavailable', { service: 'billing', reason: 'not_configured' }, '[nuxt-backend] requestCancellation: the cancel page is off. Turn it on: defineBackend({ billing: { lifecycle: { cancelPage: true } } }).')
    const declared = checked(input)
    // The bot check first: a refused call spends none of the limits.
    await verifyHuman(ctx, input.human, { action: 'cancellation', subject: declared.email })
    await throttle(ctx, declared.email)
    const runEffects = await createFunctionHandle(makeFunctionReference<'action'>(RUN_BILLING_EFFECTS_FUNCTION)).catch(() => undefined)
    return { receivedAt: await ctx.runMutation(cancellations.receive, { ...declared, provider: adapter.name, ...(runEffects ? { runEffects } : {}) }) }
  }

  // ── What the outbox does with one ──────────────────────────────────────

  /** The billing entities a person may cancel for: their account, or the workspaces whose billing they manage. */
  const entitiesOf = async (ctx: RunQueryCtx, userId: string): Promise<string[]> => {
    if (billTo === 'user') return [userId]
    const { page } = await ctx.runQuery(rows.findMany as FunctionReference<'query', 'internal'>, { model: 'member', where: [{ field: 'userId', value: userId }], paginationOpts: { cursor: null, numItems: 100 } }) as { page: Array<{ organizationId: string }> }
    const workspaces = page.map(member => member.organizationId)
    const managed = await Promise.all(workspaces.map(workspaceId => managesBilling(ctx, userId, workspaceId)))
    return workspaces.filter((_, index) => managed[index])
  }

  /** The paid plans that run under an address, on any provider, and whose account it is. */
  const plansOf = async (ctx: RunQueryCtx, email: string): Promise<{ userId?: string, plans: Array<{ entityId: string, subscription: BillingSubscription }> }> => {
    const user = await ctx.runQuery(rows.findOne as FunctionReference<'query', 'internal'>, { model: 'user', where: [{ field: 'email', value: email }] }) as { _id: string } | null
    if (!user) return { plans: [] }
    const plans: Array<{ entityId: string, subscription: BillingSubscription }> = []
    for (const entityId of await entitiesOf(ctx, user._id)) {
      for (const subscription of await reads.subscriptions(ctx, entityId)) {
        if (isHeld(subscription) && !await freePlan.isFreeProduct(ctx, subscription.productId)) plans.push({ entityId, subscription })
      }
    }
    return { userId: user._id, plans }
  }

  /** End the plan a cancellation means, where that is certain; else why it is the team's. A provider that fails is asked again on the next runs, then left to them. */
  const carryOut = async (ctx: RunWriteCtx, { kind, email, endsOn }: Cancellation, attempts: number): Promise<Outcome> => {
    const { userId, plans: [plan, ...others] } = await plansOf(ctx, email)
    const person = userId === undefined ? {} : { userId }
    if (!plan) return { ...person, left: 'no_plan' }
    if (others.length > 0) return { ...person, left: 'several_plans' }
    const { entityId, subscription } = plan
    const about = { ...person, entityId, subscriptionId: subscription.id, productId: subscription.productId }
    if (endsOn && subscription.currentPeriodEnd !== null && Date.parse(endsOn) > subscription.currentPeriodEnd) return { ...about, left: 'later_end' }
    // At a provider the app no longer bills with: nothing here can end it.
    if (subscription.provider !== adapter.name) return { ...about, left: 'refused' }
    try {
      const ended = await subscriptions.endWithPeriod(ctx, entityId, subscription)
      const endsAt = ended ? ended.endsAt : Date.now()
      return { ...about, scheduled: true, ...(endsAt === null ? {} : { endsAt }), ...(kind === 'cause' ? { left: 'cause' as const } : {}) }
    }
    catch (error) {
      if (attempts < PROVIDER_TRIES) throw error
      logBackend('error', 'billing.cancellation_left', `The billing provider did not take a cancellation from the cancel page: end subscription ${subscription.id} there, with its period.`, error)
      return { ...about, left: 'refused' }
    }
  }

  const settle = async (ctx: RunWriteCtx, cancellation: Cancellation, attempts: number): Promise<void> => {
    if (cancellation.settledAt !== undefined) return
    await ctx.runMutation(cancellations.settle, { id: cancellation.id, ...await carryOut(ctx, cancellation, attempts) })
  }

  /** What was declared, as both emails quote it, with the plan it was matched to. */
  const quoted = async (ctx: RunQueryCtx, { kind, name, reason, contract, endsOn, receivedAt, productId, scheduled, endsAt }: Cancellation) => ({
    kind,
    name,
    contract,
    receivedAt,
    ...(reason === undefined ? {} : { reason }),
    ...(endsOn === undefined ? {} : { endsOn }),
    // Only a plan that is set to end is named to the person: the rest is the team's to say.
    plan: productId === undefined ? null : { name: await nameOf(ctx, productId).catch(() => productId), scheduled: scheduled === true, endsAt: endsAt ?? null },
  })

  /** Confirm it to the address it named (§ 312k(4)). One that can't be sent throws, so the outbox tries again; one with nowhere to go is logged. */
  const confirm = async (ctx: RunWriteCtx, cancellation: Cancellation): Promise<void> => {
    const { id, email, locale } = cancellation
    const site = readEnv('SITE_URL')
    const { plan, ...declared } = await quoted(ctx, cancellation)
    const sent = await config.email.sendTemplate(ctx, 'cancellationReceipt', {
      email,
      ...declared,
      plan: plan?.scheduled ? { name: plan.name, endsAt: plan.endsAt, ...(site ? { manageUrl: `${site}${settingsPath}` } : {}) } : null,
    }, { ...(locale ? { fallbackLocale: locale } : {}), idempotencyKey: `nuxt-backend:cancellation:${id}` })
    if (sent === null) logBackend('error', 'billing.cancellation_receipt_failed', 'A cancellation from the cancel page was received, but its confirmation could not be sent: send it yourself, with the date and time the admin console shows.')
  }

  /** Tell the team what is left to them: an alert, and an email to each address `notify` names. */
  const tellTeam = async (ctx: RunWriteCtx, cancellation: Cancellation): Promise<void> => {
    const { id, email, left, subscriptionId } = cancellation
    if (left === undefined) return
    await ctx.runMutation(cancellations.leftToTeam, {})
    const declared = await quoted(ctx, cancellation)
    for (const address of notify) {
      const sent = await config.email.sendTemplate(ctx, 'cancellationLeft', { email: address, from: email, left, ...declared, ...(subscriptionId ? { subscriptionId } : {}) }, { idempotencyKey: `nuxt-backend:cancellation-left:${id}:${address}` })
      if (sent === null) logBackend('error', 'billing.cancellation_left', 'A cancellation from the cancel page is yours to handle, but an address `notify` names could not be told: the admin console lists it.')
    }
  }

  /** On the plan's activity trail, so whoever finds it cancelled can see how. Nobody is signed in, so nobody is named. */
  const recordOn = async (ctx: RunWriteCtx, { entityId, subscriptionId, productId, scheduled }: Cancellation): Promise<void> => {
    if (!entityId || !subscriptionId || !productId || !scheduled) return
    await recordEvent(ctx, entityId, { type: 'billing.cancellation_received', actor: null, targetId: subscriptionId, data: { productId } })
  }

  /** The outbox's steps for `cancellation.received`, in their order: each reads the row again, as the step before left it. */
  const step = (run: (ctx: RunWriteCtx, cancellation: Cancellation, attempts: number) => Promise<void>) => async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    const cancellation = await ctx.runQuery(cancellations.get, { id: effect.entityId })
    // Gone with an erasure since.
    if (cancellation) await run(ctx, cancellation, effect.attempts)
  }

  return { request, steps: { plan: step(settle), confirmation: step(confirm), team: step(tellTeam), trail: step(recordOn) } }
}
