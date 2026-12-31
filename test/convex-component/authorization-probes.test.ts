/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, defineTable, type FunctionReference, makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import presenceTest from '@convex-dev/presence/test'
import type { TestConvex } from 'convex-test'
import { RateLimiter } from '@convex-dev/rate-limiter'
import { asUser, backendTest, type TestUser, type TestUserOptions } from 'nuxt-backend/test'
import { RECENT_SIGN_IN_TTL } from '#hub/constants'
import { type BackendErrorCode, getBackendError } from '#hub/errors'
import { setupBilling } from '#hub/billing'
import { setupEmail } from '#hub/email'
import { confirmationToken, unsubscribeToken } from '../../src/convex/email/preferences/rules'
import catalog from '../fixtures/registration/backend/billing.catalog'
import { products } from '../fixtures/registration/backend/billing.generated'
import { SENSITIVE_ACTIONS } from '../../src/convex/core/sensitive-actions'
import { sha256Hex } from '../../src/convex/core/tokens'
import { inviteHash, inviteLinkToken } from '../../src/convex/access/tickets'
import { type AgentApp, registerApp } from '../../src/convex/agents/apps'
import { billingPolicies } from './authorization-policies/billing'
import { CALLERS, type InputRule, OPT_IN_POLICIES, type Policy, POLICIES, type Probe, refusingRule } from './authorization-policies'
import { GAPS } from './authorization-gaps'
import { type Kind, ownModules, readPublicFunctions, SCAFFOLD, scaffoldModules } from '../helpers/scaffold-world'
import { seedOrder, seedRecordCustomer, seedSubscription } from '../helpers/billing-records'

// Every public function of the scaffold an app gets, called the way an
// attacker would: signed out, as someone else, as someone who no longer
// belongs, through an impersonation, and with inputs
// only the server may choose. Each must refuse exactly what its policy
// (authorization-policies/) refuses, bar the known gaps of the ratchet
// (authorization-gaps.ts). The scaffold runs as an app runs it: its
// backend.ts is one defineBackend call, every packaged function deployed
// as `backend:<name>`, and test/helpers/scaffold-backend.ts resolves its
// imports, so there is no codegen and no deployment. Every option that
// builds more functions is on here (AI, referrals, presence, content reports, the
// contact form, launch phases, a shareable table), so every packaged public
// function answers from what builds it rather than refusing `unavailable`.

/** The catalog key of the credit pack a gift buys. */
const PACK = 'credits500'
const schema = defineSchema({
  strips: defineTable({ title: v.string(), authorId: v.string(), hidden: v.optional(v.boolean()) }),
})
const testApp = backendTest(schema, {
  ...scaffoldModules,
  ...ownModules,
  // convex-test finds the functions' root by its `_generated` directory.
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
}, { mounts: { presence: presenceTest } }) as unknown as () => TestConvex<ReturnType<typeof defineSchema>>
type App = ReturnType<typeof testApp>
const SITE = 'http://localhost:3000'

// The scaffold with every option on that builds functions (test/helpers/scaffold-world.ts):
// its catalog, the options an app turns on beside the generated config, and
// a shareable table. Hoisted above the imports, so each loads its factory.
vi.mock('../fixtures/registration/backend/billing.generated', async () => (await import('../helpers/scaffold-world')).scaffoldProducts())
vi.mock('../fixtures/registration/backend/config.generated', async original => (await import('../helpers/scaffold-world')).scaffoldConfig(await original()))
vi.mock('../fixtures/registration/backend/backend', async original => (await import('../helpers/scaffold-world')).scaffoldBackendFile(await original()))

// Billing reads the provider token when backend.ts loads. With none, a write
// fails on the missing token before it reaches its gate, and every probe of
// it would look refused.
vi.stubEnv('BILLING_ACCESS_TOKEN', 'probe-token')
vi.stubEnv('EMAIL_API_KEY', 're_probe')
// Better Auth signs a session out for `revokeSession`.
vi.stubEnv('SITE_URL', SITE)
const SECRET = 'probe-secret-for-the-authorization-suite-0123456789'
vi.stubEnv('AUTH_SECRET', SECRET)

// Working links of an email, for a contact that does not exist: the token is
// the authorization, and an unknown contact reads as nothing left to leave.
const LINK_TOKEN = await unsubscribeToken(SECRET, 'contact_probe', '*')
const CONFIRM_TOKEN = await confirmationToken(SECRET, 'contact_probe', 'probe', Date.now() + 86_400_000)

// An AI assistant's request, as the link it opens the consent page with carries it.
const ASSISTANT = await registerApp({ client_name: 'Assistant', redirect_uris: ['http://127.0.0.1:41999/callback'] }, 'probe-secret-for-the-authorization-suite-0123456789') as AgentApp
const ASSISTANT_QUERY = new URLSearchParams({ response_type: 'code', client_id: ASSISTANT.id, redirect_uri: 'http://127.0.0.1:41999/callback', code_challenge: 'A'.repeat(43), code_challenge_method: 'S256', resource: `${SITE}/mcp` }).toString()

beforeAll(() => {
  // Sending an email and starting a stream schedule follow-up work; nothing
  // here asserts it, so it never runs, and never outlives the suite.
  vi.useFakeTimers()
  // No provider is ever reached: every request is refused, so a call that
  // gets that far fails past its gate, and nothing leaves the machine.
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'NotPermitted', detail: 'Probes never reach a provider.' }, { status: 403 })))
  // The package logs what the refused provider calls and skipped emails
  // leave behind; the outcomes are asserted, not the log.
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

let enumerated: Promise<Map<string, Kind>> | undefined
const publicFunctions = () => enumerated ??= readPublicFunctions()

// --- The principal's world ---------------------------------------------------

const components = componentsGeneric() as unknown as Record<string, Record<string, Record<string, FunctionReference<'mutation', 'internal'>>>>
const FOREIGN = 'https://attacker.example/landing'
const PRODUCT = 'prod_probe'
// The plan a plan change switches to: the subscription is already on PRODUCT.
const OTHER_PLAN = 'prod_probe_starter'
// A catalog key the app's catalog does not have.
const OFF_CATALOG = 'off-catalog'
const CUSTOMER = 'cus_probe'
// An address the provider can send to: none goes out to an example domain.
const PRINCIPAL = 'principal@acme.dev'

/** What the principal owns, for the probes that pass someone else's ids. */
interface Owned {
  /** The principal's own account, and the workspace it is active in. */
  userId: string
  workspaceId: string
  sessionId: string
  emailId: string
  giftId: string
  /** A gift the principal sent, for the changes only its purchaser makes. */
  sentGiftId: string
  subscriptionId: string
  orderId: string
  streamId: string
  /** The token of the workspace's invite link, which the principal made. */
  inviteLink: string
  /** What the opt-in setups act on, in the opt-in app only. */
  optIn?: OptInOwned
}

function run<T>(t: App, ref: FunctionReference<'mutation', 'internal'>, args: Record<string, unknown>): Promise<T> {
  return t.mutation(ref, args as never) as Promise<T>
}

/**
 * An email sent to `to`, the principal's own address: the provider's test
 * mode takes its sandbox addresses only, so the send runs as production's
 * does. Nothing leaves: every provider request is refused.
 */
async function sentTo(t: App, send: FunctionReference<'mutation', 'internal'>, to: string): Promise<string> {
  const before = process.env.BACKEND_ENVIRONMENT
  process.env.BACKEND_ENVIRONMENT = 'production'
  try {
    return await run<string>(t, send, { to, subject: 'Probe', text: 'probe' })
  }
  finally {
    if (before === undefined) delete process.env.BACKEND_ENVIRONMENT
    else process.env.BACKEND_ENVIRONMENT = before
  }
}

/**
 * The principal's own things: another signed-in device, a sent email, a paid
 * gift, the billing entity's customer with a live subscription (set to
 * cancel at the period's end, with a plan change scheduled on it) and credits
 * (the principal's workspace, or the principal with `billTo: 'user'`), an
 * AI stream, and the workspace's invite link.
 */
async function seedOwned(t: App, principal: TestUser, entityId = principal.workspaceId): Promise<Owned> {
  const { adapter, email, gifts, billing } = components.backend!
  const now = Date.now()
  const session = await run<{ _id: string }>(t, adapter!.create!, {
    input: { model: 'session', data: { userId: principal.userId, token: `probe-device-${principal.userId}`, createdAt: now, updatedAt: now, expiresAt: now + 86_400_000 } },
  })
  const emailId = await sentTo(t, email!.send!, principal.email)
  const giftId = await run<string>(t, gifts!.create!, { recipientEmail: principal.email, purchaserUserId: 'purchaser', pack: PACK, productIds: ['prod_probe_pack'], giftProductId: 'prod_probe_pack_gift' })
  await run(t, gifts!.markPaid!, { giftId, billingOrderId: 'order_gift_probe' })
  const sentGiftId = await run<string>(t, gifts!.create!, { recipientEmail: 'friend@example.com', purchaserUserId: principal.userId, pack: PACK, productIds: ['prod_probe_pack'], giftProductId: 'prod_probe_pack_gift' })
  await run(t, gifts!.markPaid!, { giftId: sentGiftId, billingOrderId: 'order_sent_gift_probe' })
  if (entityId) {
    await seedRecordCustomer(t, entityId, CUSTOMER)
    await seedSubscription(t, entityId, {
      subscriptionId: 'sub_probe', customerId: CUSTOMER, productId: PRODUCT,
      // Set to end, so its owner may uncancel it (and revoke it, below).
      cancelAtPeriodEnd: true,
      // A plan change scheduled for the period's end, which its owner may cancel.
      pendingChange: { productId: OTHER_PLAN, appliesAt: now + 86_400_000 },
    })
    // A paid order of the pack, for the invoice and the refund.
    await seedOrder(t, entityId, { orderId: 'order_probe', customerId: CUSTOMER, productId: 'prod_probe_pack' })
    await run(t, billing!.upsert!, {
      userId: entityId, customerId: CUSTOMER, activeProductIds: [PRODUCT], benefits: [],
      meters: [{ meterId: 'meter_probe', consumedUnits: 0, creditedUnits: 10, balance: 10 }],
    })
  }
  const streamId = await run<string>(t, components.backend!.ai!.createRequest!, { name: 'probe', entityId: entityId ?? '', userId: principal.userId, args: '{}', cost: 0, externalId: `stream-${session._id}` })
  const inviteLink = await inviteLinkToken(SECRET, principal.workspaceId ?? '', now)
  if (principal.workspaceId) {
    await run(t, components.backend!.workspaces!.replaceInviteLink!, { workspaceId: principal.workspaceId, tokenHash: await inviteHash(SECRET, inviteLink), createdBy: principal.userId, createdAt: now, expiresAt: now + 86_400_000, maxUses: 5 })
  }
  return { userId: principal.userId, workspaceId: entityId ?? '', sessionId: session._id, emailId, giftId, sentGiftId, subscriptionId: 'sub_probe', orderId: 'order_probe', streamId, inviteLink }
}

/**
 * Another manager's own plan, so a read of their entity answers with it
 * rather than the free plan's `null`, which reads like a refusal.
 */
async function seedOtherPlan(t: App, entityId: string): Promise<void> {
  await seedRecordCustomer(t, entityId, 'cus_other')
  await seedSubscription(t, entityId, { subscriptionId: 'sub_other', customerId: 'cus_other', productId: PRODUCT })
}

/**
 * An account that held the principal's workspace and role when its token
 * was minted, and holds neither now: its membership is gone and its role is
 * back to `user`, as after a removal and a demotion.
 */
async function formerMember(t: App, principal: TestUser, role: string | undefined) {
  const { adapter } = components.backend!
  const former = await asUser(t, { workspace: principal.workspaceId ?? true, workspaceRole: 'admin', role })
  await run(t, adapter!.deleteOne!, {
    input: { model: 'member', where: [{ field: 'userId', value: former.userId }, { field: 'organizationId', value: former.workspaceId! }] },
  })
  await run(t, adapter!.updateOne!, { input: { model: 'user', where: [{ field: '_id', value: former.userId }], update: { role: 'user' } } })
  return former
}

/**
 * A personal workspace the account owns besides the one it joined, as every
 * real account has from its first sign-in: what a gift is bought from and
 * claimed into, so an account acting on its own has a billing entity of its
 * own.
 */
async function withPersonalWorkspace<T extends TestUser>(t: App, user: T): Promise<T> {
  const { adapter } = components.backend!
  const now = Date.now()
  const workspace = await run<{ _id: string }>(t, adapter!.create!, {
    input: { model: 'organization', data: { name: 'Personal', slug: `personal-${user.userId.toLowerCase()}`, createdAt: now } },
  })
  await run(t, adapter!.create!, { input: { model: 'member', data: { organizationId: workspace._id, userId: user.userId, role: 'owner', createdAt: now } } })
  return user
}

type Caller = Pick<TestConvex<never>, 'query' | 'mutation' | 'action'>

/** A fresh app with the principal's world in it, and the caller the probe calls as. */
/** A deletion waiting out its grace period for the account, so the read of it has something to answer whoever asks about their own. */
async function withDeletion<User extends TestUser>(t: App, user: User): Promise<User> {
  await run(t, components.backend!.account!.requestDeletion!, { userId: user.userId, graceMs: 30 * 86_400_000, tokenHash: `probe-hash-${user.userId}` })
  return user
}

/** The app a probe runs on, and how its functions are found and its principal's world seeded beyond {@link seedOwned}. */
interface Surface {
  app: () => App
  functions: () => Promise<Map<string, Kind>>
  seed?: (t: App, principal: TestUser, owned: Owned) => Promise<Owned>
}

const SCAFFOLD_SURFACE: Surface = { app: testApp, functions: publicFunctions }

async function probeWorld(policy: Policy, probe: Probe | 'principal', surface: Surface = SCAFFOLD_SURFACE, sandbox?: Pick<TestUserOptions, 'passkeyOnly' | 'signInMethod'>): Promise<{ t: App, caller: Caller, owned: Owned }> {
  const t = surface.app()
  const role = policy.access === 'admin' ? 'admin' : undefined
  const impersonatedBy = probe === 'impersonated' ? (await asUser(t, { role: 'admin', workspace: false })).userId : undefined
  // A sign-in a minute past the window a sensitive action takes.
  const signedInAt = probe === 'stale' ? Date.now() - (RECENT_SIGN_IN_TTL + 60_000) : undefined
  const principal = await withDeletion(t, await asUser(t, { email: PRINCIPAL, role, impersonatedBy, signedInAt, ...sandbox }))
  const seeded = await seedOwned(t, principal)
  const owned = surface.seed ? await surface.seed(t, principal, seeded) : seeded
  switch (probe) {
    case 'anonymous':
      return { t, caller: t.withRequestMetadata({ ip: '203.0.113.7' }), owned }
    case 'otherUser':
      return { t, caller: await withPersonalWorkspace(t, await withDeletion(t, await asUser(t, { workspace: principal.workspaceId, workspaceRole: 'member' }))), owned }
    case 'otherWorkspace':
      return { t, caller: await withPersonalWorkspace(t, await withDeletion(t, await formerMember(t, principal, role))), owned }
    case 'otherManager': {
      // The owner of a workspace of their own, with a plan of its own, passing the principal's ids.
      const manager = await withDeletion(t, await asUser(t))
      await seedOtherPlan(t, manager.workspaceId!)
      return { t, caller: manager, owned }
    }
    default:
      return { t, caller: principal, owned }
  }
}

// --- The calls ---------------------------------------------------------------

/** Where the buyer lands, and the metadata, with the probe's input in place of the page's. */
function landing(input: InputRule | undefined) {
  return {
    origin: SITE,
    successUrl: input === 'redirect' ? FOREIGN : `${SITE}/billing`,
    // Keys the package reads back from a paid order to deliver a gift.
    ...(input === 'metadata' ? { metadata: { gift: 'true', giftId: 'gift_of_someone_else' } } : {}),
  }
}

/** The arguments each function is called with; `{}` when it takes none. */
const ARGS: Record<string, (owned: Owned, input?: InputRule) => Record<string, unknown>> = {
  'backend:getRateLimit': () => ({ name: 'write' }),
  'backend:previewInviteLink': owned => ({ token: owned.inviteLink }),
  'backend:joinWorkspace': owned => ({ token: owned.inviteLink }),
  // A membership nobody has: past every gate, nothing changes hands.
  'backend:transferWorkspace': () => ({ memberId: 'member_probe' }),
  'backend:createWorkspaceRole': () => ({ name: 'Bookkeeper', permissions: [] }),
  // A role the workspace never made: past every gate, nothing changes.
  'backend:updateWorkspaceRole': () => ({ id: 'role-probe', name: 'Bookkeeper', permissions: [] }),
  'backend:deleteWorkspaceRole': () => ({ id: 'role-probe' }),
  'backend:listAdminUsers': () => ({ paginationOpts: { numItems: 10, cursor: null } }),
  'backend:listAdminModerationFlags': () => ({ paginationOpts: { numItems: 10, cursor: null } }),
  'backend:getModerationStatement': owned => ({ flagId: owned.optIn!.flagId }),
  'backend:getAdminUser': owned => ({ userId: owned.userId }),
  'backend:listAdminWorkspaces': () => ({ paginationOpts: { numItems: 10, cursor: null } }),
  'backend:getAdminWorkspace': owned => ({ workspaceId: owned.workspaceId }),
  // A kill switch the scaffold always has, back to its default.
  'backend:setFlag': () => ({ key: 'pause_ai', override: null }),
  'backend:getAdminFunnel': () => ({ weeks: 4 }),
  'backend:recordSource': () => ({ answer: 'friend' }),
  'backend:listActivity': () => ({ paginationOpts: { numItems: 10, cursor: null } }),
  'backend:listWorkspaceActivity': () => ({ paginationOpts: { numItems: 10, cursor: null } }),
  'backend:listAdminActivity': () => ({ paginationOpts: { numItems: 10, cursor: null } }),
  'backend:listNotifications': () => ({ paginationOpts: { numItems: 10, cursor: null } }),
  'backend:markNotificationsRead': () => ({ all: true }),
  'backend:setNotificationChannel': () => ({ type: 'auth.passkey_added', channel: 'email', enabled: true }),
  // Without the scaffold's key pair, a subscription is refused past every gate (`unavailable`).
  'backend:subscribePush': () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/probe', p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }),
  'backend:unsubscribePush': () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/probe' }),
  'ai:transform': () => ({ prompt: 'probe' }),
  'backend:getAdminCosts': () => ({ since: 0 }),
  // The scaffold declares no consents: a kind it doesn't know is refused past every gate.
  'backend:grantConsent': () => ({ kind: 'terms' }),
  'backend:withdrawConsent': () => ({ kind: 'gallery' }),
  'backend:chooseStorage': () => ({ purposes: ['analytics'] }),
  // A link's token that names no deletion: the call answers `false`, nobody's account is touched.
  'backend:cancelAccountDeletion': () => ({ token: 'probe-token' }),
  'backend:updateProfile': () => ({ name: 'Probe' }),
  'backend:revokeSession': owned => ({ sessionId: owned.sessionId }),
  // The credit pack: the principal already holds a plan, and a second plan
  // is refused for that, past every gate.
  'backend:createCheckout': (_, input) => ({
    pack: input === 'catalog' ? OFF_CATALOG : PACK,
    ...landing(input),
    ...(input === 'trial' ? { trial: { interval: 'week', count: 52 } } : {}),
    ...(input === 'discount' ? { discount: 'founder' } : {}),
    ...(input === 'consent' ? { digitalConsent: false } : {}),
  }),
  'backend:createPortal': (_, input) => ({ returnUrl: input === 'redirect' ? FOREIGN : `${SITE}/billing` }),
  // A plan's catalog key is off the gift catalog too: gifts are packs only.
  'backend:createGiftCheckout': (_, input) => ({ pack: input === 'catalog' ? 'pro' : PACK, ...landing(input), recipientEmail: 'friend@example.com' }),
  'backend:listGifts': () => ({ direction: 'received' }),
  'backend:claimGift': owned => ({ giftId: owned.giftId }),
  'backend:resendGift': owned => ({ giftId: owned.sentGiftId }),
  'backend:changeGiftRecipient': owned => ({ giftId: owned.sentGiftId, recipientEmail: 'another@example.com' }),
  'backend:rescheduleGift': owned => ({ giftId: owned.sentGiftId, deliverAt: Date.now() + 5 * 86_400_000 }),
  'backend:cancelGift': owned => ({ giftId: owned.sentGiftId }),
  'backend:changePlan': (owned, input) => ({ subscriptionId: owned.subscriptionId, plan: input === 'catalog' ? OFF_CATALOG : 'starter' }),
  // At once: the seeded subscription is already set to end, which refuses a second period-end cancel.
  'backend:cancelSubscription': owned => ({ subscriptionId: owned.subscriptionId, atPeriodEnd: false }),
  'backend:acceptSaveOffer': () => ({ offerId: 'offer_probe' }),
  'backend:withdraw': owned => ({ subscriptionId: owned.subscriptionId }),
  'backend:uncancelSubscription': owned => ({ subscriptionId: owned.subscriptionId }),
  'backend:cancelPlanChange': owned => ({ subscriptionId: owned.subscriptionId }),
  'backend:pauseSubscription': owned => ({ subscriptionId: owned.subscriptionId }),
  'backend:resumeSubscription': owned => ({ subscriptionId: owned.subscriptionId }),
  'backend:getInvoiceUrl': owned => ({ orderId: owned.orderId }),
  'backend:refundOrder': owned => ({ orderId: owned.orderId, reason: 'customer_request' }),
  'backend:getAdminRevenue': () => ({ since: Date.now() - 7 * 24 * 60 * 60 * 1000 }),
  'backend:getEmailStatus': owned => ({ emailId: owned.emailId }),
  // The scaffold declares no topics: one it doesn't know is refused past every gate.
  'backend:setEmailTopic': () => ({ topic: 'probe', subscribed: true }),
  'backend:recordTimeZone': () => ({ timeZone: 'Europe/Dublin' }),
  'backend:getEmailLink': () => ({ token: LINK_TOKEN }),
  'backend:unsubscribeByLink': () => ({ token: LINK_TOKEN }),
  'backend:confirmEmailTopic': () => ({ confirm: CONFIRM_TOKEN }),
  'backend:dismissAnnouncement': () => ({ id: 'announcement_probe' }),
  // A notice that names no announcement, or one past its own checks: nothing is published or sent.
  'backend:publishAnnouncement': () => ({ message: '', expiresAt: 0 }),
  'backend:endAnnouncement': () => ({ id: 'announcement_probe' }),
  'backend:previewAnnouncement': () => ({ id: 'announcement_probe' }),
  'backend:sendAnnouncement': () => ({ id: 'announcement_probe' }),
  'backend:cancelAnnouncement': () => ({ id: 'announcement_probe' }),
  'backend:listAdminSuppressions': () => ({ paginationOpts: { numItems: 10, cursor: null } }),
  // An address nobody suppressed: past every gate, nothing is lifted and no provider is called.
  'backend:liftSuppression': () => ({ email: 'probe@example.com' }),
  'backend:listAdminWebhooks': () => ({ limit: 10 }),
  // A delivery the log does not hold: past every gate, refused on its id, and no provider is called.
  'backend:replayWebhook': () => ({ service: 'email', deliveryId: 'msg_probe' }),

  // The opt-in setups, on the principal's seeded things (seedOptIn).
  'backend:reportContent': owned => ({ subject: { table: 'strips', id: owned.optIn!.stripId }, reason: 'abuse' }),
  'backend:requestCancellation': () => ({ kind: 'ordinary', name: 'Probe', email: 'canceller@example.com', contract: 'Probe.' }),
  'backend:sendNotice': () => ({ url: `${SITE}/strips/probe`, reason: 'illegal', details: 'Probe.', name: 'Probe', email: 'notifier@example.com', goodFaith: true }),
  'backend:getAppeal': owned => ({ token: owned.optIn!.appealToken }),
  'backend:appealDecision': owned => ({ token: owned.optIn!.appealToken, text: 'Probe.' }),
  'backend:decideReport': owned => ({ subject: { table: 'strips', id: owned.optIn!.stripId }, action: 'dismiss', reason: 'Probe.' }),
  'backend:flagCrime': owned => ({ subject: { table: 'strips', id: owned.optIn!.stripId } }),
  'backend:decideAppeal': owned => ({ appealId: owned.optIn!.appealId, outcome: 'uphold', reason: 'Probe.' }),
  'backend:checkInvite': () => ({ code: 'probe-code' }),
  'backend:setAccessPhase': () => ({ phase: 'public' }),
  'backend:createInvite': () => ({ kind: 'code', label: 'Probe', maxUses: 1 }),
  // An id nothing has: past every gate, nothing is revoked.
  'backend:revokeInvite': () => ({ id: 'invite_probe' }),
  'backend:admitEmails': () => ({ emails: ['admitted@example.com'] }),
  'backend:joinWaitlist': () => ({ email: 'joiner@example.com' }),
  'backend:getWaitlistStatus': owned => ({ token: owned.optIn!.waitlistToken }),
  'backend:leaveWaitlist': owned => ({ token: owned.optIn!.waitlistToken }),
  'backend:admitWaitlist': () => ({ ids: [] }),
  'backend:declineWaitlist': () => ({ ids: [] }),
  // An id nothing has: past every gate, nothing is noted.
  'backend:noteWaitlist': () => ({ id: 'entry_probe', note: 'Probe.' }),
  // Clearing a plan nobody made: past every gate, nothing changes.
  'backend:planWaitlistWave': () => ({ size: null }),
  'backend:startUpload': () => ({ size: 4 }),
  'backend:finishUpload': owned => owned.optIn!.sent,
  'backend:getFileUrl': owned => ({ storageId: owned.optIn!.storageId }),
  'backend:getShareLink': owned => ({ table: 'strips', id: owned.optIn!.stripId }),
  'backend:enableShareLink': owned => ({ table: 'strips', id: owned.optIn!.stripId }),
  'backend:revokeShareLink': owned => ({ table: 'strips', id: owned.optIn!.stripId }),
  'backend:sendHeartbeat': owned => ({ roomId: 'probe', userId: owned.userId, sessionId: 'tab_probe', interval: 10_000 }),
  'backend:listRoomMembers': owned => ({ roomToken: owned.optIn!.roomToken }),
  'backend:leaveRoom': owned => ({ sessionToken: owned.optIn!.roomSessionToken }),
  'backend:createApiKey': () => ({ name: 'Probe', permissions: ['strips:read'], days: 1 }),
  'backend:replaceApiKey': owned => ({ id: owned.optIn!.apiKeyId, overlap: 'none', days: 1 }),
  'backend:updateApiKey': owned => ({ id: owned.optIn!.apiKeyId, name: 'Probed' }),
  'backend:revokeApiKey': owned => ({ id: owned.optIn!.apiKeyId }),
  'backend:addWebhookEndpoint': () => ({ url: 'https://hooks.example.com/probe' }),
  'backend:updateWebhookEndpoint': owned => ({ id: owned.optIn!.webhookId, description: 'Probed' }),
  'backend:replaceWebhookSecret': owned => ({ id: owned.optIn!.webhookId, overlap: 'none' }),
  // On, which spends `write`; off spends nothing.
  'backend:setWebhookPaused': owned => ({ id: owned.optIn!.webhookId, paused: false }),
  'backend:removeWebhookEndpoint': owned => ({ id: owned.optIn!.webhookId }),
  'backend:testWebhookEndpoint': owned => ({ id: owned.optIn!.webhookId }),
  'backend:listWebhookDeliveries': owned => ({ endpointId: owned.optIn!.webhookId, paginationOpts: { numItems: 5, cursor: null } }),
  'backend:getWebhookDelivery': owned => ({ id: owned.optIn!.webhookDeliveryId }),
  'backend:replayWebhookDelivery': owned => ({ id: owned.optIn!.webhookDeliveryId }),
  'backend:replayWebhookFailures': owned => ({ endpointId: owned.optIn!.webhookId }),
  'backend:claimReferral': () => ({ code: 'NOPE' }),
  'backend:getReferralPreview': owned => ({ code: owned.optIn!.referralCode }),
  'backend:setReferralSharing': () => ({ share: true }),
  'backend:resolveReferral': () => ({ id: 'referral_probe', resolution: 'void' }),
  'backend:reviewConnection': () => ({ query: ASSISTANT_QUERY }),
  'backend:approveConnection': owned => ({ requestId: owned.optIn!.connectRequestId, workspaceId: owned.workspaceId, permissions: ['strips:read'] }),
  'backend:declineConnection': owned => ({ requestId: owned.optIn!.connectRequestId }),
  // An id nothing has: past every gate, nothing is disconnected.
  'backend:disconnectApp': () => ({ connectionId: 'connection_probe' }),
  'backend:submitContactMessage': () => ({ name: 'Probe', email: 'sender@example.com', message: 'A probe of the contact form.' }),
  'backend:getSandboxInbox': () => ({ address: 'delivered@resend.dev' }),
  'backend:replyToInbox': () => ({ kind: 'contact', id: 'contact_probe', text: 'Probe.' }),
}

/** The limits a write spends only past the point its probe is answered at: what it is asked about is checked first. */
const SPENDS_LATER: Record<string, readonly string[]> = {
  'backend:claimGift': ['billingSync'],
  'backend:acceptSaveOffer': ['billingSync'],
  'backend:withdraw': ['billingSync'],
  'backend:replyToInbox': ['admin'],
  // The scaffold's cancel page is off, which is said first. The commerce suites spend them.
  'backend:requestCancellation': ['cancellation', 'cancellationGlobal'],
}

/** The codes that refuse a caller: who they are, not what they sent. */
const CALLER_REFUSALS = new Set<BackendErrorCode>(['unauthenticated', 'forbidden', 'no_workspace', 'reauthentication_required'])

/** The fields an `input:<rule>` probe must be refused on, as `invalid_input`. */
const INPUT_FIELDS: Record<InputRule, readonly string[]> = {
  catalog: ['plan', 'interval', 'pack'],
  redirect: ['successUrl', 'origin', 'returnUrl'],
  metadata: ['metadata'],
  trial: ['trial'],
  discount: ['discount'],
  consent: ['digitalConsent'],
}

/**
 * The ids a function takes that must be the caller's. Someone else's may be
 * answered as no such id (`invalid_input` on that field), so the answer never
 * tells which ids exist: `revokeSession` does.
 */
const OWNED_FIELDS = ['requestId', 'sessionId', 'giftId', 'orderId', 'subscriptionId', 'emailId', 'streamId', 'file', 'endpointId', 'deliveryId']

/** The `forbidden` reasons that refuse a caller for each rule a probe breaks. */
const RULE_REASONS: Record<string, readonly string[]> = {
  impersonation: ['impersonating'],
  member: ['not_member'],
  admin: ['admin_only', 'role'],
  owned: ['not_owner', 'not_recipient', 'cannot_share', 'presence_user', 'presence_room'],
  banned: ['banned'],
}

/**
 * Whether the refusal is the one the rule names, so a probe refused for
 * some other reason never passes for the rule it probes: a signed-out
 * caller is `unauthenticated` (or the auth component's own
 * `ConvexError("Unauthenticated")` from `getAuthUser`), a member who
 * manages no billing `not_billing_manager` or whose role lacks the function's
 * permission `permission`, and a removed one `not_member`,
 * someone else's id `invalid_input` on that id, `not_found`, or `forbidden` as not
 * theirs, and every other rule its own `forbidden` reason.
 */
function refusedByRule(probe: Probe, rule: string, error: unknown): boolean {
  const refusal = getBackendError(error)
  if (probe === 'anonymous') return refusal ? refusal.code === 'unauthenticated' : (error as { data?: unknown } | null)?.data === 'Unauthenticated'
  if (rule === 'recent') return refusal?.code === 'reauthentication_required'
  if (rule === 'owned' && refusal?.code === 'invalid_input') return OWNED_FIELDS.includes(refusal.data.field ?? '')
  if (rule === 'owned' && refusal?.code === 'not_found') return true
  const reasons = rule === 'manage' ? (probe === 'otherUser' ? ['not_billing_manager', 'permission'] : ['not_member']) : RULE_REASONS[rule] ?? []
  return refusal?.code === 'forbidden' && reasons.includes(refusal.data.reason ?? '')
}

/**
 * Whether `error` refuses `probe`. A caller probe its policy refuses is
 * refused only by the rule it breaks (see {@link refusedByRule}); one its
 * policy lets through counts as refused by anything that refuses a caller:
 * `unauthenticated`, `forbidden`, `no_workspace`. An `input:<rule>` probe
 * only by `invalid_input` on a field of its rule, or by the argument
 * validator where the function takes no such field. The principal's own call
 * is refused by either. Anything else — `unavailable` from the refused
 * provider request, `not_ready`, a crash — came from past the gate.
 */
function refuses(probe: Probe | 'principal', error: unknown, rule: string | null): boolean {
  const refusal = getBackendError(error)
  const byCaller = refusal ? CALLER_REFUSALS.has(refusal.code) : (error as { data?: unknown } | null)?.data === 'Unauthenticated'
  const byInput = (rule: InputRule) => (refusal?.code === 'invalid_input' && INPUT_FIELDS[rule].includes(refusal.data.field ?? ''))
    || INPUT_FIELDS[rule].some(field => String(error).includes(`Unexpected field \`${field}\` in object`))
  if (probe === 'principal') return byCaller || refusal?.code === 'invalid_input'
  if (probe.startsWith('input:')) return byInput(probe.slice(6) as InputRule)
  return rule ? refusedByRule(probe, rule, error) : byCaller
}

interface Outcome {
  through: boolean
  /** A rate limit answered: the probe never reached the gate it tests, so the run proves nothing. */
  rateLimited: boolean
  /** The function refused as one the app's options never built: the probe reached no gate. */
  unconfigured?: boolean
  /** What came back, for the failure message. */
  detail: string
}

/**
 * Whether a call got through its gate, as `probe`. A refusal is a refusing
 * error (see {@link refuses}), or a query's `null` (reads answer signed-out
 * and refused callers with `null`, so a reactive client settles instead of
 * retrying). A `null` carries no reason, so it counts for whichever rule
 * the probe breaks; what keeps that sound is the principal's own call, which
 * must get through with the same arguments — a query that answered `null`
 * to everyone would fail it. Anything else got through: a result, or a
 * failure past the gate, such as the scaffold's empty credit catalog or the
 * refused provider request.
 */
/** The input fields whose refusal means the call passed its gate, for a function that cannot succeed on the scaffold as it is. */
const PAST_THE_GATE: Record<string, string[]> = {
  'backend:grantConsent': ['kind'],
  'backend:withdrawConsent': ['kind'],
  // No offer was made, and no purchase is inside its withdrawal period, on the scaffold.
  'backend:acceptSaveOffer': ['offer'],
  'backend:withdraw': ['subscriptionId'],
  // The scaffold declares no topics, and the probes' notice is past its own checks or names no broadcast.
  'backend:setEmailTopic': ['topic'],
  'backend:publishAnnouncement': ['message'],
  'backend:previewAnnouncement': ['id'],
  // The scaffold's log holds no delivery to replay.
  'backend:replayWebhook': ['deliveryId'],
  // The opt-in app has no support inbox to reply from.
  'backend:replyToInbox': ['id'],
  // The membership is nobody's: past every gate, nothing changes hands.
  'backend:transferWorkspace': ['memberId'],
  'backend:updateWorkspaceRole': ['id'],
  'backend:deleteWorkspaceRole': ['id'],
  // The id names no entry: past every gate, nothing is noted.
  'backend:noteWaitlist': ['id'],
}

/** Call `path` (its registry key) as `calledAs`, where an app mounts it under another module. */
async function attempt(caller: Caller, kind: Kind, path: string, args: Record<string, unknown>, probe: Probe | 'principal', rule: string | null, calledAs = path): Promise<Outcome> {
  try {
    const run = caller[kind] as (ref: FunctionReference<Kind>, args: Record<string, unknown>) => Promise<unknown>
    const result = await run(makeFunctionReference<typeof kind>(calledAs), args)
    if (kind === 'query' && result === null) return { through: false, rateLimited: false, detail: 'null' }
    return { through: true, rateLimited: false, detail: `returned ${JSON.stringify(result)?.slice(0, 120)}` }
  }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const refusal = getBackendError(error)
    const code = refusal ? ` (${refusal.code}${refusal.code === 'invalid_input' ? ` ${refusal.data.field}` : ''}${refusal.code === 'forbidden' ? ` ${refusal.data.reason}` : ''})` : ''
    // A refusal of the kind itself is past every gate: the scaffold declares no consents to agree to.
    const pastGate = probe === 'principal' && refusal?.code === 'invalid_input' && (PAST_THE_GATE[path] ?? []).includes(refusal.data.field ?? '')
    return { through: pastGate || !refuses(probe, error, rule), rateLimited: refusal?.code === 'rate_limited', unconfigured: refusal?.code === 'unavailable' && refusal.data.reason === 'unconfigured', detail: `threw "${message.slice(0, 200)}"${code}` }
  }
}

function probesOf(policy: Policy): Probe[] {
  return [...CALLERS, ...(policy.inputs ?? []).map(rule => `input:${rule}` as const)]
}

// --- The suite ---------------------------------------------------------------

describe('the authorization policy registry', () => {
  // The first to call: it imports every module of the scaffold, and the package behind it.
  test('gives every public function of the scaffold a policy, and no other', async () => {
    const exported = [...(await publicFunctions()).keys()].sort()
    // The enumeration itself: a scaffold without these would mean the glob read nothing.
    expect(exported).toEqual(expect.arrayContaining(['backend:getAuthUser', 'backend:createCheckout', 'backend:setFlag', 'backend:reportContent', 'backend:joinWaitlist', 'ai:transform']))
    expect(Object.keys(POLICIES).filter(path => Object.hasOwn(OPT_IN_POLICIES, path)), 'a function in both registries').toEqual([])
    expect(exported, 'a public function without a policy, or a policy without its function').toEqual(Object.keys({ ...POLICIES, ...OPT_IN_POLICIES }).sort())
  }, 30_000)

  test('gives every public mutation and action a row of the sensitive-action table, which its policy agrees with', async () => {
    const functions = await publicFunctions()
    const rows = Object.entries(SENSITIVE_ACTIONS).filter(([key]) => !key.startsWith('/'))
    const policies = { ...POLICIES, ...OPT_IN_POLICIES }
    // The table holds the package's writes, not the fixture's own (`ai:transform`).
    const writes = [...functions].filter(([path, kind]) => kind !== 'query' && path.startsWith('backend:')).map(([path]) => path)
    expect(writes.filter(path => !rows.some(([row]) => row === path)), 'a public write without a row').toEqual([])
    for (const [path, row] of rows) {
      const policy = policies[path]
      expect(policy, `${path} has a row, and no policy`).toBeDefined()
      expect(writes, `${path} is a row, and no public write of the scaffold`).toContain(path)
      expect(row.recentSignIn !== null, `${path}: recent sign-in`).toBe(policy!.recentSignIn === true)
      expect(row.impersonation, `${path}: impersonation`).toBe(policy!.impersonation ?? 'allowed')
    }
  })

  test('calls each function with arguments only it takes', () => {
    for (const path of Object.keys(ARGS)) expect({ ...POLICIES, ...OPT_IN_POLICIES }, `ARGS names ${path}`).toHaveProperty([path])
  })

  test('keeps the ratchet to real gaps: a known function, a probe its policy refuses, once each', () => {
    const seen = new Set<string>()
    for (const gap of GAPS) {
      const policy = POLICIES[gap.fn]
      expect(policy, `the gap names ${gap.fn}, which has no policy`).toBeDefined()
      expect(probesOf(policy!), `${gap.fn} is never probed as ${gap.probe}`).toContain(gap.probe)
      expect(gap.rule, `${gap.fn} as ${gap.probe}`).toBe(refusingRule(policy!, gap.probe))
      expect(gap.closedBy).toMatch(/^[A-Z][A-Z0-9]*\d[a-z]?$/)
      const key = `${gap.fn} ${gap.probe}`
      expect(seen.has(key), `${key} is listed twice`).toBe(false)
      seen.add(key)
    }
  })
})

function probeEach(policies: Record<string, Policy>, surface: Surface, name: string) {
  describe.each(Object.entries(policies))(name, (path, policy) => probeFunction(path, policy, surface))
}

function probeFunction(path: string, policy: Policy, surface: Surface) {
  const call = async (probe: Probe | 'principal') => {
    const kind = (await surface.functions()).get(path)
    expect(kind, `${path} is not a public function of its app`).toBeDefined()
    const { caller, owned } = await probeWorld(policy, probe, surface)
    const input = probe.startsWith('input:') ? probe.slice(6) as InputRule : undefined
    const rule = probe === 'principal' ? null : refusingRule(policy, probe)
    const outcome = await attempt(caller, kind!, path, ARGS[path]?.(owned, input) ?? {}, probe, rule)
    expect(outcome.rateLimited, `a rate limit answered, so the gate was never tested: ${outcome.detail}`).toBe(false)
    expect(outcome.unconfigured, `no option of the app builds it, so the gate was never tested: ${outcome.detail}`).toBeFalsy()
    return outcome
  }

  test(policy.access === 'public' ? 'lets anyone through' : 'lets its principal through', async () => {
    const limit = vi.spyOn(RateLimiter.prototype, 'limit')
    const outcome = await call(policy.access === 'public' ? 'anonymous' : 'principal')
    const spent = [...new Set(limit.mock.calls.map(([, name]) => String(name)))].sort()
    limit.mockRestore()
    expect(outcome.through, `refused its own principal: ${outcome.detail}`).toBe(true)
    const row = SENSITIVE_ACTIONS[path]
    if (!row) return
    const named = [...new Set(Object.values(row.limit ?? {}).flat())].sort()
    const later = SPENDS_LATER[path] ?? []
    expect(later.filter(name => !(named as string[]).includes(name)), `SPENDS_LATER names a limit ${path} does not have`).toEqual([])
    expect(spent, `the limits ${path} spends (${outcome.detail})`).toEqual(named.filter(name => !later.includes(name)))
  })

  test.each(probesOf(policy))('as %s', async (probe) => {
    const rule = refusingRule(policy, probe)
    const gap = GAPS.find(entry => entry.fn === path && entry.probe === probe)
    const outcome = await call(probe)
    if (gap) {
      expect(outcome.through, `${gap.closedBy} closed it: drop the gap from authorization-gaps.ts (${outcome.detail})`).toBe(true)
    }
    else if (rule) {
      expect(outcome.through, `got through where the policy (${rule}) refuses it: ${outcome.detail}`).toBe(false)
    }
    else {
      expect(outcome.through, `refused where the policy lets it through: ${outcome.detail}`).toBe(true)
    }
  })
}

probeEach(POLICIES, SCAFFOLD_SURFACE, '%s')

// --- The opt-in setups -------------------------------------------------------

// Every public function beyond what the scaffold exported before
// defineBackend: content reports, launch phases and invitations, the
// waitlist, files and share links, referrals, the contact form and the
// support inbox. The same app builds them (its options above turn each on),
// and each gets a policy of OPT_IN_POLICIES and the same probes, with the
// principal's world seeded with what they act on.

/** What the opt-in functions act on: the principal's own, where they have an owner. */
interface OptInOwned {
  /** A strip the principal wrote: reported and open, with a live share link. */
  stripId: string
  /** A file the principal uploaded. */
  storageId: string
  /** An upload the principal started and sent, not finished yet. */
  sent: { uploadId: string, storageId: string }
  /** The appeal link of a decision that hid another strip of the principal's. */
  appealToken: string
  /** The open appeal of a third decision. */
  appealId: string
  /** A waitlist entry's signed status link. */
  waitlistToken: string
  /** The principal's referral code. */
  referralCode: string
  /** The room the principal is in, and the token of the tab that keeps it there. */
  roomToken: string
  roomSessionToken: string
  /** A moderation decision about the principal's upload. */
  flagId: string
  /** An AI assistant's request the principal has on the consent page. */
  connectRequestId: string
  /** A working API key of the principal's workspace. */
  apiKeyId: string
  /** An address of the workspace's webhooks, and what was sent to it. */
  webhookId: string
  webhookDeliveryId: string
}

const APPEAL_TOKEN = 'probe-appeal-token-hidden-0001'
const APPEALED_TOKEN = 'probe-appeal-token-appealed-0002'

const internalRef = (path: string) => makeFunctionReference<'mutation'>(path) as unknown as FunctionReference<'mutation', 'internal'>

/** The principal's things the opt-in functions act on. */
async function seedOptIn(t: App, principal: TestUser, owned: Owned): Promise<Owned> {
  const { reports, storage, waitlist, referrals, moderation, apiKeys, agents, outgoing } = components.backend!
  const [stripId, hiddenId, appealedId] = await Promise.all([0, 1, 2].map(() => run<string>(t, internalRef('probe:seedStrip'), { authorId: principal.userId })))
  const subject = (id: string) => ({ table: 'strips', id })
  for (const id of [stripId!, hiddenId!, appealedId!]) await run(t, reports!.fileReport!, { subject: subject(id), reporterId: 'reporter_probe', reason: 'abuse' })
  for (const [id, token] of [[hiddenId!, APPEAL_TOKEN], [appealedId!, APPEALED_TOKEN]] as const) {
    await run(t, reports!.decide!, { subject: subject(id), action: 'hidden', reason: 'Probe.', ground: 'terms', by: 'admin_probe', authorId: principal.userId, appealTokenHash: await sha256Hex(token) })
  }
  await run(t, reports!.fileAppeal!, { tokenHash: await sha256Hex(APPEALED_TOKEN), text: 'Probe.' })
  const rows = await t.query(reports!.reportsConsole! as unknown as FunctionReference<'query', 'internal'>, {}) as { appeals: Array<{ id: string }> }
  const storageId = await run<string>(t, internalRef('probe:seedFile'), { userId: principal.userId })
  const { uploadId } = await run<{ uploadId: string }>(t, storage!.startUpload!, { userId: principal.userId })
  const sentId = await t.action(components.backend!.testKit!.upload! as unknown as FunctionReference<'action', 'internal'>, { bytes: new Uint8Array([1, 2, 3, 4]).buffer }) as string
  await run(t, storage!.enableShare!, { table: 'strips', rowId: stripId!, tokenHash: await sha256Hex('probe-share'), userId: principal.userId })
  await run(t, waitlist!.stage!, { email: 'waiting@example.com', key: 'join_probe', source: 'form' })
  const waitlistToken = await run<string>(t, internalRef('probe:seedEntry'), { email: 'waiting@example.com', join: 'join_probe' })
  const { code: referralCode } = await run<{ code: string }>(t, referrals!.codeFor!, { userId: principal.userId })
  const { roomToken, sessionToken: roomSessionToken } = await run<{ roomToken: string, sessionToken: string }>(t, (components.presence as unknown as { public: Record<string, FunctionReference<'mutation', 'internal'>> }).public.heartbeat!, { roomId: 'probe', userId: principal.userId, sessionId: 'tab_seed', interval: 10_000 })
  await run(t, moderation!.record!, { userId: principal.userId, stage: 'upload', categories: ['sexual'], blocked: true, escalate: false, model: 'azure-content-safety', providers: ['azure-content-safety'], automated: true, days: 90 })
  const connectRequestId = await run<string>(t, agents!.request!, { userId: principal.userId, app: { id: 'https://assistant.example/client.json', name: 'Assistant', host: 'assistant.example' }, redirectUri: 'https://assistant.example/callback', codeChallenge: 'probe', permissions: ['strips:read'] })
  const flags = await t.query(moderation!.list! as unknown as FunctionReference<'query', 'internal'>, { paginationOpts: { numItems: 1, cursor: null } }) as { page: Array<{ id: string }> }
  const apiKeyId = await run<string>(t, apiKeys!.create!, { workspaceId: owned.workspaceId, name: 'Probe', permissions: ['strips:read'], createdBy: principal.userId, secret: { hash: 'probe', start: 'app_test_prob', end: 'e' }, maxLive: 5 })
  const { endpoint: { id: webhookId } } = await run<{ endpoint: { id: string } }>(t, outgoing!.addEndpoint!, { workspaceId: owned.workspaceId, url: 'https://hooks.example.com/in', events: [] })
  const { deliveryId: webhookDeliveryId } = await run<{ deliveryId: string }>(t, outgoing!.sendTest!, { workspaceId: owned.workspaceId, endpointId: webhookId, body: '{}' })
  return { ...owned, optIn: { webhookId, webhookDeliveryId, apiKeyId, stripId: stripId!, storageId, sent: { uploadId, storageId: sentId }, appealToken: APPEAL_TOKEN, appealId: rows.appeals[0]!.id, waitlistToken, referralCode, roomToken, roomSessionToken, flagId: flags.page[0]!.id, connectRequestId } }
}

const OPT_IN_SURFACE: Surface = { ...SCAFFOLD_SURFACE, seed: seedOptIn }

probeEach(OPT_IN_POLICIES, OPT_IN_SURFACE, '%s (opt-in)')

// --- A token that outlived its caller -------------------------------------------

// A session's token stays valid for up to fifteen minutes after the account
// is banned or the session is ended, by signing the device out or signing
// out everywhere. Every write, and every member, billing and
// administrator's function, reads the account and the session again, so it
// refuses that caller at once: a ban as `forbidden`, an ended session as
// `unauthenticated`. Only a query of the account's own may answer from the
// token (SECURITY.md).
const mayLag = (path: string, policy: Policy) => policy.access === 'authed' && /:(?:get|list)/.test(path)
const OUTLIVED = [
  ...Object.entries(POLICIES).map(([path, policy]) => [path, policy, SCAFFOLD_SURFACE] as const),
  ...Object.entries(OPT_IN_POLICIES).map(([path, policy]) => [path, policy, OPT_IN_SURFACE] as const),
].filter(([path, policy]) => policy.access !== 'public' && !mayLag(path, policy))

test('only a query of the account\'s own may answer from a token that outlived its caller', async () => {
  const functions = await publicFunctions()
  const lagging = Object.entries({ ...POLICIES, ...OPT_IN_POLICIES }).filter(([path, policy]) => mayLag(path, policy)).map(([path]) => path)
  expect(lagging.filter(path => functions.get(path) !== 'query')).toEqual([])
})

describe.each(OUTLIVED)('%s with a token that outlived its caller', (path, policy, surface) => {
  const refusal = async (end: 'account' | 'session') => {
    const kind = (await surface.functions()).get(path)!
    const { t, caller, owned } = await probeWorld(policy, 'principal', surface)
    const { adapter } = components.backend!
    const { userId, sessionId } = caller as unknown as TestUser
    if (end === 'account') await run(t, adapter!.updateOne!, { input: { model: 'user', where: [{ field: '_id', value: userId }], update: { banned: true } } })
    else await run(t, adapter!.deleteOne!, { input: { model: 'session', where: [{ field: '_id', value: sessionId! }] } })
    const call = caller[kind] as (ref: FunctionReference<Kind>, args: Record<string, unknown>) => Promise<unknown>
    return call(makeFunctionReference<typeof kind>(path), ARGS[path]?.(owned) ?? {}).then(
      result => kind === 'query' && result === null ? null : `returned ${JSON.stringify(result)?.slice(0, 120)}`,
      (error: unknown) => {
        const { code, data } = getBackendError(error) ?? { code: String(error).slice(0, 200), data: {} }
        const refused = end === 'session' ? code === 'unauthenticated' : code === 'forbidden' && ['banned', 'admin_only'].includes((data as { reason?: string }).reason ?? '')
        return refused ? null : `threw ${code} ${JSON.stringify(data)}`
      },
    )
  }

  test('refuses an account banned since', async () => {
    expect(await refusal('account')).toBeNull()
  })

  test('refuses a session ended since', async () => {
    expect(await refusal('session')).toBeNull()
  })
})

// --- A sandbox's administrators ------------------------------------------------

// A sandbox is a public demo whose dev inbox anyone may read: every admin
// gate holds its administrators to one rule there — a passkey-only account,
// signed in to this very session with a passkey. A session a code opened
// is refused (`passkey_only_admin`, or a query's `null`), even once the
// account turned passkey-only; the same administrator signed in with a
// passkey gets through. Every admin function of the scaffold and the
// opt-in setups is probed, so a gate that decides the role its own way
// can't skip the rule.
const SANDBOX_ADMIN = [
  ...Object.entries(POLICIES).map(([path, policy]) => [path, policy, SCAFFOLD_SURFACE] as const),
  ...Object.entries(OPT_IN_POLICIES).map(([path, policy]) => [path, policy, OPT_IN_SURFACE] as const),
].filter(([, policy]) => policy.access === 'admin')

describe.each(SANDBOX_ADMIN)('%s on a sandbox', (path, policy, surface) => {
  const before = process.env.BACKEND_ENVIRONMENT
  beforeEach(() => {
    process.env.BACKEND_ENVIRONMENT = 'sandbox'
  })
  afterEach(() => {
    if (before === undefined) delete process.env.BACKEND_ENVIRONMENT
    else process.env.BACKEND_ENVIRONMENT = before
  })

  const call = async (signInMethod: 'passkey' | 'email-otp') => {
    const kind = (await surface.functions()).get(path)!
    const { caller, owned } = await probeWorld(policy, 'principal', surface, { passkeyOnly: true, signInMethod })
    const run = caller[kind] as (ref: FunctionReference<Kind>, args: Record<string, unknown>) => Promise<unknown>
    // A read answers a refused caller `null`, as the main probes count it.
    const nullRefuses = kind === 'query'
    return run(makeFunctionReference<typeof kind>(path), ARGS[path]?.(owned) ?? {}).then(result => ({ result, error: null, nullRefuses }), (error: unknown) => ({ result: undefined, error, nullRefuses }))
  }

  test('refuses an administrator whose session a code opened', async () => {
    const { result, error, nullRefuses } = await call('email-otp')
    const refusal = getBackendError(error)
    const refused = refusal ? refusal.code === 'forbidden' && refusal.data.reason === 'passkey_only_admin' : nullRefuses && error === null && result === null
    expect(refused, `got through: ${error ? String(error).slice(0, 200) : JSON.stringify(result)?.slice(0, 120)}`).toBe(true)
  })

  test('lets the same administrator in, signed in with a passkey', async () => {
    const { result, error, nullRefuses } = await call('passkey')
    const refusal = getBackendError(error)
    expect((refusal?.data as { reason?: string } | undefined)?.reason, String(error).slice(0, 200)).not.toBe('passkey_only_admin')
    expect(nullRefuses && error === null && result === null, 'a read answered null').toBe(false)
  })
})

// --- Billing a user ----------------------------------------------------------

// With `billTo: 'user'` the caller is their own billing entity: there is no
// workspace to belong to, so the probes that remove or demote someone mean
// nothing. Every other row holds: who must be signed in, someone else's ids,
// the impersonated sessions each function refuses, and an
// account banned since its token was minted — refused by every billing
// function, the gifts included.
const userComponents = componentsGeneric()
const userBilling = setupBilling(userComponents as never, { email: setupEmail(userComponents as never), billTo: 'user', catalog, products })
const userBillingApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './billing.js': () => Promise.resolve({ ...userBilling.api }),
})
const USER_PROBES = ['anonymous', 'otherManager', 'impersonated', 'banned'] as const
type UserProbe = (typeof USER_PROBES)[number]
/** The member and manager rows: an admin function's gate is no different with `billTo: 'user'`. */
const USER_BILLING = Object.entries(billingPolicies).filter(([, policy]) => ['authed', 'member', 'manage'].includes(policy.access))
/** The app here mounts billing's functions as `billing:<name>`, where the scaffold deploys them as `backend:<name>`. */
const onBillingModule = (path: string) => `billing:${path.slice(path.indexOf(':') + 1)}`

describe.each(USER_BILLING)('%s with billTo: \'user\'', (path, policy) => {
  const call = async (probe: UserProbe | 'principal') => {
    const kind = (await publicFunctions()).get(path)!
    const t = userBillingApp()
    const impersonatedBy = probe === 'impersonated' ? (await asUser(t, { role: 'admin', workspace: false })).userId : undefined
    const principal = await asUser(t, { email: PRINCIPAL, impersonatedBy })
    const owned = await seedOwned(t as unknown as App, principal, principal.userId)
    // Banned after the token was minted: the token still says otherwise.
    if (probe === 'banned') {
      await run(t as unknown as App, components.backend!.adapter!.updateOne!, { input: { model: 'user', where: [{ field: '_id', value: principal.userId }], update: { banned: true } } })
    }
    // Another account, its own billing entity with a plan, passing the principal's ids.
    const other = probe === 'otherManager' ? await asUser(t) : null
    if (other) await seedOtherPlan(t as unknown as App, other.userId)
    const caller = probe === 'anonymous' ? t : other ?? principal
    const rule = probe === 'principal' ? null : probe === 'banned' ? 'banned' : refusingRule(policy, probe)
    // A banned caller is no probe of the registry: it is refused by its own rule.
    return { rule, outcome: await attempt(caller, kind, path, ARGS[path]?.(owned) ?? {}, probe === 'banned' ? 'otherUser' : probe, rule, onBillingModule(path)) }
  }

  test('lets its principal through', async () => {
    const { outcome } = await call('principal')
    expect(outcome.through, `refused its own principal: ${outcome.detail}`).toBe(true)
  })

  test.each(USER_PROBES)('as %s', async (probe) => {
    const { rule, outcome } = await call(probe)
    if (rule) expect(outcome.through, `got through where the policy (${rule}) refuses it: ${outcome.detail}`).toBe(false)
    else expect(outcome.through, `refused where the policy lets it through: ${outcome.detail}`).toBe(true)
  })
})

// --- The workspace a gift is bought from or claimed into -----------------------

// A gift lands on a workspace only through the checks every billing call
// makes: an older resolver of the app's own that ignores the rule it is
// handed, or a stale token naming a workspace the caller left, never makes
// a plain member or a former one its payer.
const olderResolver = setupBilling(userComponents as never, {
  email: setupEmail(userComponents as never),
  catalog,
  products,
  resolveEntity: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity() as { activeOrganizationId?: string } | null
    return identity?.activeOrganizationId ? { kind: 'workspace', id: identity.activeOrganizationId, email: '' } : null
  },
})
const olderResolverApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './billing.js': () => Promise.resolve({ ...olderResolver.api }),
})

describe('a gift\'s workspace', () => {
  test.each([
    ['a plain member, through a resolver that ignores its rule', 'member', 'not_billing_manager'],
    ['a former member, through a resolver that ignores its rule', 'former', 'not_member'],
  ] as const)('is refused to %s', async (_, kind, reason) => {
    const t = olderResolverApp()
    const principal = await asUser(t, { email: PRINCIPAL })
    await seedOwned(t as unknown as App, principal)
    const caller = kind === 'member'
      ? await asUser(t, { workspace: principal.workspaceId, workspaceRole: 'member' })
      : await formerMember(t as unknown as App, principal, undefined)
    const refusal = await caller.action(makeFunctionReference<'action'>('billing:createGiftCheckout'), ARGS['backend:createGiftCheckout']!({} as Owned)).catch((error: unknown) => getBackendError(error))
    expect(refusal).toMatchObject({ code: 'forbidden', data: { reason } })
  })

  test('is refused to a former member whose stale token names it, with the default resolver', async () => {
    // No personal workspace of their own: the token's workspace is all they have.
    const t = testApp()
    const principal = await asUser(t, { email: PRINCIPAL })
    await seedOwned(t, principal)
    const caller = await formerMember(t, principal, undefined)
    const refusal = await caller.action(makeFunctionReference<'action'>('backend:createGiftCheckout'), ARGS['backend:createGiftCheckout']!({} as Owned)).catch((error: unknown) => getBackendError(error))
    expect(refusal).toMatchObject({ code: 'forbidden', data: { reason: 'not_member' } })
  })
})
