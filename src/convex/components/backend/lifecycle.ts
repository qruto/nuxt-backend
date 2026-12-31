import { vOnCompleteArgs } from '@convex-dev/workpool'
import { type Infer, v } from 'convex/values'
import { undeliverableReason } from '../../core/delivery.js'
import { DAY_MS, quietHoursEnd, vResolvedCaps } from '../../email/preferences/rules.js'
import { ANNUAL_SWITCH_AFTER_PAYMENTS, type FlowSettings, TRIAL_ENDING_MIN_DAYS, vFlowSettings } from '../../email/lifecycle/flows.js'
import { emailProvider } from '../../email/provider.js'
import { logBackend } from '../../core/log.js'
import { normalizeEmail } from '../../core/tokens.js'
import { internal } from './_generated/api.js'
import type { Doc, Id } from './_generated/dataModel.js'
import { env, internalAction, internalMutation, mutation, type MutationCtx, query } from './_generated/server.js'
import { contactFor, decideSend, inTopic, queueProviderSync } from './preferences.js'
import { providerPool } from './providerPool.js'

/**
 * Lifecycle email: the component's half of `defineBackend({ email: { lifecycle } })` and
 * `email.automations.track`. Each flow's email is a template and an
 * automation at the email provider, started by an event the package sends
 * it; here each person's run of a flow waits for its step, is checked
 * against their topic and the sending rules when it is due (never when it
 * starts), and is stopped by the event that makes it moot. The events wait
 * in one queue (`providerPool.ts`), so a batch due at the same minute goes
 * out at the pace the provider allows. The flows'
 * settings come from `email sync`, so a flow starts only once its template
 * and automation exist.
 */

type Run = Doc<'lifecycleRuns'>
type Settings = Doc<'lifecycleSettings'>

/** The most due runs one sweep takes; the sweep comes back for the rest. */
const SWEEP_BATCH = 50

/** How many times an event the provider rate-limited is sent in a row, over about five minutes. */
const SEND_ATTEMPTS = 8

/** A step still rate-limited after those comes due again this much later. */
const LIMITED_RETRY_MS = 15 * 60 * 1000

/** How long a step is put back so: the provider's daily quota is over by then, and later the email is stale. */
const LIMITED_GIVE_UP_MS = DAY_MS

/** The wait before the next try after `attempt` rate-limited ones: doubling, with up to as much again at random, so events refused together do not come back together. */
const backoffMs = (attempt: number) => 2 ** attempt * 1000 * (1 + Math.random())

/**
 * Whether the provider surely took nothing of an event and asks for it
 * later: a rate limit. Any other failure may come after it took the event
 * (a timeout, a lost answer, a server error), and a second try would start
 * its automation twice, so it is not tried again.
 */
function rateLimited(error: { statusCode?: number | null, name?: string }): boolean {
  return error.statusCode === 429 || error.name === 'rate_limit_exceeded'
}

/** Log why a step was skipped: the rule and the flow, never the address. */
function logSkipped(reason: 'unsubscribed' | 'capped' | 'sunset', flow: string): void {
  if (reason === 'unsubscribed') logBackend('info', 'email.skipped_unsubscribed', `A ${flow} lifecycle email was not sent: its recipient is not in the topic.`)
  else if (reason === 'capped') logBackend('info', 'email.skipped_capped', `A ${flow} lifecycle email was not sent: its recipient reached the weekly cap.`)
  else logBackend('info', 'email.skipped_sunset', `A ${flow} lifecycle email was not sent: its recipient has not engaged for the sunset period.`)
}

/** How long a finished run of a flow sent more than once is kept. */
export const LIFECYCLE_RUN_RETENTION_MS = 90 * DAY_MS

/** What reaches the flows: a sign-up, the app's own event, a billing event, as the activity trail records it. */
export interface LifecycleSignal {
  /** `signed-up`, a billing event (`billing.credits_low`), or the app's own event's name. */
  type: string
  userId?: string
  email?: string
  /** The billing entity a billing event is about. */
  entityId?: string
  data?: Record<string, unknown>
}

async function settingsOf(ctx: { db: MutationCtx['db'] }): Promise<Settings | null> {
  return ctx.db.query('lifecycleSettings').first()
}

/** `email sync` keeps the flows' settings here once their templates and automations exist. */
export const configure = mutation({
  args: { flows: v.array(vFlowSettings), caps: vResolvedCaps },
  returns: v.null(),
  handler: async (ctx, { flows, caps }) => {
    const row = await settingsOf(ctx)
    if (row) await ctx.db.patch('lifecycleSettings', row._id, { flows, caps, syncedAt: Date.now() })
    else await ctx.db.insert('lifecycleSettings', { flows, caps, syncedAt: Date.now() })
    return null
  },
})

/** The flows' settings as `email sync` last kept them: what `doctor` compares the code with. */
export const settings = query({
  args: {},
  returns: v.union(v.null(), v.object({ flows: v.array(vFlowSettings), caps: vResolvedCaps, syncedAt: v.number() })),
  handler: async (ctx) => {
    const row = await ctx.db.query('lifecycleSettings').first()
    return row ? { flows: row.flows, caps: row.caps, syncedAt: row.syncedAt } : null
  },
})

/** The accounts a billing entity's lifecycle email goes to: the account itself, or the workspace's owners. */
async function billingRecipients(ctx: MutationCtx, entityId: string): Promise<Array<{ userId: string, email: string }>> {
  const userId = ctx.db.normalizeId('user', entityId)
  const user = userId ? await ctx.db.get('user', userId) : null
  if (user) return [{ userId: user._id, email: user.email }]
  const owners: Array<{ userId: string, email: string }> = []
  for (const member of await ctx.db.query('member').withIndex('organizationId', q => q.eq('organizationId', entityId)).take(50)) {
    if (!member.role.split(',').map(role => role.trim()).includes('owner')) continue
    const id = ctx.db.normalizeId('user', member.userId)
    const owner = id ? await ctx.db.get('user', id) : null
    if (owner) owners.push({ userId: owner._id, email: owner.email })
  }
  return owners
}

/** Who a signal is about: a billing entity's accounts, else the account it names. */
async function recipientsOf(ctx: MutationCtx, signal: LifecycleSignal): Promise<Array<{ userId: string, email: string }>> {
  if (signal.entityId && signal.type.startsWith('billing.')) return billingRecipients(ctx, signal.entityId)
  if (!signal.userId) return []
  const id = ctx.db.normalizeId('user', signal.userId)
  const user = id ? await ctx.db.get('user', id) : null
  const email = user?.email ?? signal.email
  return email ? [{ userId: signal.userId, email: normalizeEmail(email) }] : []
}

/** The newest runs of a flow that are looked through for the ones to stop. */
const RUNS_READ = 100

/**
 * Stop a person's runs of a flow that have not gone yet: for a billing
 * event, the ones of its entity. A cancellation leaves a trial's run
 * waiting, as the person may take it back: the run asks the subscription
 * when it is due ({@link trialStanding}).
 */
async function stopRuns(ctx: MutationCtx, userId: string, flow: string, reason: string, entityId: string | undefined): Promise<void> {
  for (const run of await ctx.db.query('lifecycleRuns').withIndex('userId_flow', q => q.eq('userId', userId).eq('flow', flow)).order('desc').take(RUNS_READ)) {
    if (run.entityId !== undefined && (run.entityId !== entityId || reason === 'billing.subscription_canceled')) continue
    if (run.state === 'waiting' || run.state === 'held' || run.state === 'sending') await ctx.db.patch('lifecycleRuns', run._id, { state: 'stopped', reason })
  }
}

/** When a flow's emails are due for this signal, or `null` when the signal does not start it (a short trial, a payment other than the third monthly one). */
async function dueTimes(ctx: MutationCtx, flow: FlowSettings, signal: LifecycleSignal, now: number): Promise<number[] | null> {
  if (flow.flow === 'trialEnding') {
    const endsAt = signal.data?.trialEndsAt
    const days = signal.data?.trialDays
    if (typeof endsAt !== 'number' || typeof days !== 'number' || days < TRIAL_ENDING_MIN_DAYS) return null
    const at = endsAt - flow.delays[0]!
    return at > now ? [at] : null
  }
  if (flow.flow === 'annualSwitch') {
    if (signal.data?.interval !== 'month' || !signal.entityId) return null
    const { entityId } = signal
    const isAccount = ctx.db.normalizeId('user', entityId) !== null
    const trail = ctx.db.query('auditEvents')
    const paid = isAccount
      ? trail.withIndex('type_subjectId', q => q.eq('type', 'billing.order_paid').eq('subjectId', entityId))
      : trail.withIndex('type_entityId', q => q.eq('type', 'billing.order_paid').eq('entityId', entityId))
    const monthly = (await paid.order('desc').take(200)).filter(row => row.data?.interval === 'month').length
    if (monthly !== ANNUAL_SWITCH_AFTER_PAYMENTS) return null
  }
  return flow.delays.map(delay => now + delay)
}

/**
 * What a flow's event carries to its automation, for its conditions and its
 * template: a win-back's cancellation `reason`, from the entity's
 * `billing.subscription_canceled` since its last subscription began.
 */
async function eventData(ctx: MutationCtx, flow: FlowSettings, signal: LifecycleSignal): Promise<Record<string, string> | undefined> {
  const entityId = signal.entityId
  if (flow.flow !== 'winBack' || !entityId) return undefined
  // The trail names a workspace as the event's entity, and an account billed on its own as its subject.
  const latest = async (type: string) => {
    const trail = ctx.db.query('auditEvents')
    const entity = await trail.withIndex('type_entityId', q => q.eq('type', type).eq('entityId', entityId)).order('desc').first()
    return entity ?? await ctx.db.query('auditEvents').withIndex('type_subjectId', q => q.eq('type', type).eq('subjectId', entityId)).order('desc').first()
  }
  const canceled = await latest('billing.subscription_canceled')
  const created = await latest('billing.subscription_created')
  const reason = canceled && (!created || created.at <= canceled.at) ? canceled.data?.reason : undefined
  return typeof reason === 'string' && reason ? { reason } : undefined
}

/** Start one person's run of a flow: a step per email, the due ones fired at once. A flow sent once starts once; another run of the flow takes the place of a waiting one. */
async function startRun(ctx: MutationCtx, flow: FlowSettings, recipient: { userId: string, email: string }, times: number[], data: Record<string, string> | undefined, entityId: string | undefined): Promise<void> {
  const earlier = await ctx.db.query('lifecycleRuns').withIndex('userId_flow', q => q.eq('userId', recipient.userId).eq('flow', flow.flow)).first()
  if (earlier && flow.once) return
  if (earlier) await stopRuns(ctx, recipient.userId, flow.flow, 'restarted', entityId)
  const now = Date.now()
  for (const [step, dueAt] of times.entries()) {
    const id = await ctx.db.insert('lifecycleRuns', { userId: recipient.userId, email: recipient.email, flow: flow.flow, step, dueAt, state: 'waiting', once: flow.once, ...(entityId ? { entityId } : {}), ...(data ? { data } : {}) })
    if (dueAt <= now) await ctx.scheduler.runAfter(0, internal.lifecycle.fire, { runId: id })
  }
}

/**
 * What one signal does to the flows: it stops the waiting runs it makes
 * moot, then starts the flows it starts, for each account it is about.
 * Answers whether the welcome flow sends the welcome, so the packaged one
 * is not sent too.
 */
export async function onLifecycleSignal(ctx: MutationCtx, signal: LifecycleSignal): Promise<{ welcome: boolean }> {
  const row = await settingsOf(ctx)
  if (!row) return { welcome: false }
  const relevant = row.flows.filter(flow => flow.start === signal.type || flow.stopOn.includes(signal.type))
  if (relevant.length === 0) return { welcome: false }
  const now = Date.now()
  let welcome = false
  const entityId = signal.type.startsWith('billing.') ? signal.entityId : undefined
  for (const recipient of await recipientsOf(ctx, signal)) {
    for (const flow of relevant.filter(flow => flow.stopOn.includes(signal.type))) await stopRuns(ctx, recipient.userId, flow.flow, signal.type, entityId)
    for (const flow of relevant.filter(flow => flow.start === signal.type)) {
      const times = await dueTimes(ctx, flow, signal, now)
      if (!times) continue
      await startRun(ctx, flow, recipient, times, await eventData(ctx, flow, signal), entityId)
      if (flow.flow === 'welcome') welcome = true
    }
  }
  return { welcome }
}

const vSignal = v.object({ type: v.string(), userId: v.optional(v.string()), email: v.optional(v.string()), entityId: v.optional(v.string()), data: v.optional(v.record(v.string(), v.any())) })

/** A sign-up or another event the app's setup reports: the flows it starts and stops. */
export const signal = mutation({
  args: vSignal,
  returns: v.object({ welcome: v.boolean() }),
  handler: async (ctx, args) => onLifecycleSignal(ctx, args),
})

/**
 * Send one event of the app's own to the email provider for an address's
 * contact (`email.automations.track`): the contact is made when the
 * deployment has none, and the provider gets the event through the queue,
 * so the call returns at once. The flows it starts and stops follow.
 */
export const track = mutation({
  args: { event: v.string(), email: v.string(), userId: v.optional(v.string()), payload: v.optional(v.record(v.string(), v.any())) },
  returns: v.null(),
  handler: async (ctx, { event, email, userId, payload }) => {
    const contact = await contactFor(ctx, email, userId)
    if (contact.pendingSync !== false) await queueProviderSync(ctx, contact._id)
    await providerPool.enqueueAction(ctx, internal.lifecycle.sendEvent, { event, email: contact.email, ...(payload ? { payload } : {}), attempt: 1 }, { retry: false })
    if (userId) await onLifecycleSignal(ctx, { type: event, userId, email: contact.email })
    return null
  },
})

/** Log an event that is not sent again, and what that means (`unsent`). */
function logUnsent(event: string, unsent: string, error?: unknown): void {
  logBackend('warn', 'email.event_unsent', `The ${event} event failed at the email provider; it is not sent again, so ${unsent}.`, error)
}

/** What a lifecycle email's event that is not sent again means. */
const FLOW_UNSENT = 'its lifecycle email goes at most once'

/** Send one event to the email provider: `limited` when it took nothing and asks for it later, `unsent` for any other failure, with its error. */
async function sendProviderEvent(key: string | undefined, args: { event: string, email: string, payload?: Record<string, unknown> }): Promise<{ outcome: 'sent' } | { outcome: 'limited' | 'unsent', error: unknown }> {
  const { error } = await (await emailProvider(key)).events.send({ event: args.event, email: args.email, ...(args.payload ? { payload: args.payload } : {}) })
  if (!error) return { outcome: 'sent' }
  return { outcome: rateLimited(error) ? 'limited' : 'unsent', error }
}

/** One event of the app's own to the provider; a rate limit is waited out with backoff, a few times, and any other failure is not tried again. */
export const sendEvent = internalAction({
  args: { event: v.string(), email: v.string(), payload: v.optional(v.record(v.string(), v.any())), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const key = env.EMAIL_API_KEY
    if (!key) return null
    const answer = await sendProviderEvent(key, args)
    if (answer.outcome === 'sent') return null
    if (answer.outcome === 'limited' && args.attempt < SEND_ATTEMPTS) {
      await providerPool.enqueueAction(ctx, internal.lifecycle.sendEvent, { ...args, attempt: args.attempt + 1 }, { retry: false, runAfter: backoffMs(args.attempt) })
      return null
    }
    logUnsent(args.event, 'the automations listening for it start at most once', answer.error)
    return null
  },
})

/**
 * What the sending rules make of a lifecycle or marketing step as it comes
 * due: skipped, held to the quiet hours' end, or `null` when it goes. A
 * step that was held, or waited in the queue, was counted already: as it
 * goes it asks only the topic and the quiet hours again, so a person who
 * left the topic meanwhile gets nothing, and nobody is written to at night.
 */
async function holdOrSkip(ctx: MutationCtx, run: Run, flow: Settings['flows'][number], caps: Settings['caps'], email: string): Promise<Partial<Run> | null> {
  if (flow.kind === 'transactional') return null
  if (run.state !== 'waiting') {
    const contact = await contactFor(ctx, email, run.userId)
    if (flow.topic && !await inTopic(ctx, contact, flow.topic, flow.explicit)) {
      logSkipped('unsubscribed', flow.flow)
      return { state: 'skipped', reason: 'unsubscribed' }
    }
    const until = quietHoursEnd(Date.now(), contact.timeZone, caps.quietHours)
    return until === null ? null : { state: 'held', dueAt: until }
  }
  const decision = await decideSend(ctx, { email, userId: run.userId, ...(flow.topic ? { topic: flow.topic } : {}), caps, explicit: flow.explicit })
  if (decision.outcome === 'skipped') {
    logSkipped(decision.reason, flow.flow)
    return { state: 'skipped', reason: decision.reason }
  }
  return decision.at !== null && decision.at > Date.now() ? { state: 'held', dueAt: decision.at } : null
}

/** Write what became of a step that does not go now. */
async function endStep(ctx: MutationCtx, run: Run, fields: Partial<Run>): Promise<null> {
  await ctx.db.patch('lifecycleRuns', run._id, fields)
  return null
}

/**
 * What the subscription makes of a trial's notice as it comes due: stopped
 * when no trial of the entity runs on into a paid plan, put off when the
 * trial's end has moved, or `null` when it goes.
 */
async function trialStanding(ctx: MutationCtx, run: Run, flow: FlowSettings): Promise<Partial<Run> | null> {
  const { entityId } = run
  if (flow.flow !== 'trialEnding' || entityId === undefined) return null
  const running = await ctx.db.query('billingSubscriptions').withIndex('entityId_endedAt', q => q.eq('entityId', entityId).eq('endedAt', null)).take(20)
  const trial = running.find(subscription => subscription.status === 'trialing' && !subscription.cancelAtPeriodEnd && !subscription.extra)
  if (!trial) return { state: 'stopped', reason: 'no_trial' }
  const dueAt = (trial.trialEnd ?? 0) - flow.delays[0]!
  return dueAt > Date.now() ? { state: 'waiting', dueAt } : null
}

/**
 * The event of a step that may go, as everything stands now, or `null`
 * when it may not, with the reason kept on its row: transactional email
 * goes, a trial's notice while the trial stands; lifecycle and marketing email passes the person's topic, the sunset
 * rule, the weekly cap and the quiet hours first.
 */
async function eventOf(ctx: MutationCtx, run: Run, row: Settings | null): Promise<{ event: string, email: string } | null> {
  const flow = row?.flows.find(entry => entry.flow === run.flow)
  if (!row || !flow) return endStep(ctx, run, { state: 'stopped', reason: 'flow_off' })
  // The account's address now; a deleted account is written to no more.
  const userId = ctx.db.normalizeId('user', run.userId)
  const user = userId ? await ctx.db.get('user', userId) : null
  if (!user) return endStep(ctx, run, { state: 'stopped', reason: 'no_account' })
  const email = normalizeEmail(user.email)
  const held = await trialStanding(ctx, run, flow) ?? await holdOrSkip(ctx, run, flow, row.caps, email)
  return held ? endStep(ctx, run, held) : { event: flow.eventName, email }
}

/** One due step of a run: queued for the provider when it may go. */
async function processRun(ctx: MutationCtx, run: Run, row: Settings | null): Promise<void> {
  const event = await eventOf(ctx, run, row)
  if (!event) return
  await ctx.db.patch('lifecycleRuns', run._id, { state: 'sending', email: event.email })
  await queueStep(ctx, run._id, 1)
}

/** Put a step's event in the queue; after a rate limit, a while later. Not by the queue's own retries: a job lost midway may have reached the provider. */
async function queueStep(ctx: MutationCtx, runId: Id<'lifecycleRuns'>, attempt: number): Promise<void> {
  await providerPool.enqueueAction(ctx, internal.lifecycle.deliver, { runId }, { retry: false, onComplete: internal.lifecycle.delivered, context: { runId, attempt }, ...(attempt > 1 ? { runAfter: backoffMs(attempt - 1) } : {}) })
}

/** A step due at once: fired as it starts. */
export const fire = internalMutation({
  args: { runId: v.id('lifecycleRuns') },
  returns: v.null(),
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get('lifecycleRuns', runId)
    if (run && (run.state === 'waiting' || run.state === 'held') && run.dueAt <= Date.now()) await processRun(ctx, run, await settingsOf(ctx))
    return null
  },
})

/** The component's schedule: every step that came due, a batch at a time. */
export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now()
    const row = await settingsOf(ctx)
    let taken = 0
    for (const state of ['waiting', 'held'] as const) {
      for (const run of await ctx.db.query('lifecycleRuns').withIndex('state_dueAt', q => q.eq('state', state).lte('dueAt', now)).take(SWEEP_BATCH - taken)) {
        await processRun(ctx, run, row)
        taken++
      }
    }
    if (taken >= SWEEP_BATCH) await ctx.scheduler.runAfter(0, internal.lifecycle.sweep, {})
    return null
  },
})

/** The event of a queued step as its turn comes, or `null` when it was stopped or erased meanwhile, or may not go any more. */
export const take = internalMutation({
  args: { runId: v.id('lifecycleRuns') },
  returns: v.union(v.null(), v.object({ event: v.string(), email: v.string(), payload: v.optional(v.record(v.string(), v.string())) })),
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get('lifecycleRuns', runId)
    if (run?.state !== 'sending') return null
    const event = await eventOf(ctx, run, await settingsOf(ctx))
    return event && { ...event, ...(run.data ? { payload: run.data } : {}) }
  },
})

/** What became of a step's event: `null` when `take` kept it back. */
const vDelivery = v.union(v.null(), v.literal('sent'), v.literal('limited'), v.literal('unsent'), v.literal('undeliverable'))

/** Start a flow's automation for one person, with what its event carries: the provider sends the flow's email. Test mode keeps it to test addresses. */
export const deliver = internalAction({
  args: { runId: v.id('lifecycleRuns') },
  returns: vDelivery,
  handler: async (ctx, { runId }): Promise<Infer<typeof vDelivery>> => {
    const event = await ctx.runMutation(internal.lifecycle.take, { runId })
    if (!event) return null
    const reason = undeliverableReason(event.email)
    if (reason) {
      logBackend('warn', 'email.undeliverable', `A lifecycle email (${event.event}) was not sent: ${reason}.`)
      return 'undeliverable'
    }
    const answer = await sendProviderEvent(env.EMAIL_API_KEY, event)
    if (answer.outcome === 'unsent') logUnsent(event.event, FLOW_UNSENT, answer.error)
    return answer.outcome
  },
})

/** A rate-limited step: tried again, a little later each time, then put back to come due again, for a day. */
async function putBack(ctx: MutationCtx, run: Run, attempt: number): Promise<void> {
  if (attempt < SEND_ATTEMPTS) return queueStep(ctx, run._id, attempt + 1)
  const now = Date.now()
  const limitedAt = run.limitedAt ?? now
  if (now - limitedAt < LIMITED_GIVE_UP_MS) return void await ctx.db.patch('lifecycleRuns', run._id, { state: 'held', dueAt: now + LIMITED_RETRY_MS, limitedAt })
  logUnsent(run.flow, `it was rate-limited for a day, and ${FLOW_UNSENT}`)
  await ctx.db.patch('lifecycleRuns', run._id, { state: 'skipped', reason: 'unsent' })
}

/**
 * A step's job ended. The step is `sent` once the provider took its event,
 * also when it was stopped while the event was on its way. A job that was
 * lost may have reached the provider, so it is not sent again.
 */
export const delivered = internalMutation({
  args: vOnCompleteArgs(v.object({ runId: v.id('lifecycleRuns'), attempt: v.number() })),
  handler: async (ctx, { context: { runId, attempt }, result }) => {
    const run = await ctx.db.get('lifecycleRuns', runId)
    if (!run) return
    const delivery = result.kind === 'success' ? result.returnValue as Infer<typeof vDelivery> : 'unsent'
    if (delivery === 'sent') return void await ctx.db.patch('lifecycleRuns', runId, { state: 'sent', reason: undefined })
    if (delivery === null || run.state !== 'sending') return
    if (delivery === 'limited') return putBack(ctx, run, attempt)
    if (result.kind === 'failed') logUnsent(run.flow, FLOW_UNSENT, result.error)
    await ctx.db.patch('lifecycleRuns', runId, { state: 'skipped', reason: delivery })
  },
})

/** An account's part of an erasure, one batch: every run of it goes. `true` while rows are left. */
export async function eraseLifecycle(ctx: MutationCtx, userId: string | undefined, budget: number): Promise<boolean> {
  if (!userId) return false
  const runs = await ctx.db.query('lifecycleRuns').withIndex('userId_flow', q => q.eq('userId', userId)).take(budget)
  for (const run of runs) await ctx.db.delete('lifecycleRuns', run._id)
  return runs.length >= budget
}

/** Retention, one batch: a finished run of a flow that may run again, 90 days after it was due. A flow sent once keeps its row, which says it was. */
export async function pruneLifecycleRuns(ctx: MutationCtx, before: number, batch: number): Promise<{ pruned: number, done: boolean }> {
  let pruned = 0
  for (const state of ['sent', 'skipped', 'stopped'] as const) {
    const rows = await ctx.db.query('lifecycleRuns').withIndex('once_state_dueAt', q => q.eq('once', false).eq('state', state).lt('dueAt', before)).take(batch - pruned)
    for (const run of rows) {
      await ctx.db.delete('lifecycleRuns', run._id as Id<'lifecycleRuns'>)
      pruned++
    }
    // A batch filled across the states may leave rows in a later one: the next batch reads them.
    if (pruned >= batch) return { pruned, done: false }
  }
  return { pruned, done: true }
}
