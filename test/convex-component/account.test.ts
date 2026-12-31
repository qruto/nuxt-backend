/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import resendComponent from '@convex-dev/resend/test'
import { componentsGeneric, defineSchema, defineTable, type FunctionReference, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import component, { asUser, backendTest, seedWorkspace } from 'nuxt-backend/test'
import { api } from '#hub/component-api'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import schema from '#hub/component-schema'
import { ACCOUNT_DATA_SOURCES, NO_PERSONAL_DATA } from '../../src/convex/auth/account/data'
import { ACCOUNT_EXPORT_LINK_MS, ACCOUNT_EXPORTS_PER_DAY, ERASURE_ATTEMPTS, ERASURE_PARTICIPANTS } from '../../src/convex/components/backend/account'
import { getBackendError } from '#hub/errors'
import { setupAccount } from '#hub/account'
import { setupAudit } from '#hub/audit'
import { addressDigest } from '../../src/convex/access/waitlist/rules'
import { unzipSync } from 'fflate'
import { seedRecordCustomer } from '../helpers/billing-records'
import { exportedAccount } from '../helpers/account-export'
import { EXPORT_SOURCES } from '../../src/convex/components/backend/exports'
import { exportReader } from '../../src/convex/auth/account/export'

/** The late rounds the app's part of an erasure retries a participant in, past its quick retries (auth/account/index.ts). */
const LATE_ROUNDS = 3

// Export and complete erasure. First the component on its own: the erasure
// sweep seeds a person in every table that holds anything of one, erases
// them, and then reads every table of the component for their id and their
// address; then the export's file and its link. Then the app's half, as
// `backend/account.ts` builds it: the export a person makes, the providers'
// and the app's own part of an erasure with its retries, and an erasure by
// address for someone without an account. The auth layer's part (the
// deletion route, the typed confirmation, the only-owner refusal) runs on
// Better Auth's routes in test/unit/account-erasure-flow.test.ts.

const GONE = 'gone@example.com'

describe('the erasure sweep', () => {
  let root: ReturnType<typeof convexTest>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    root = convexTest(schema, component.modules)
    resendComponent.register(root, 'resend')
    vi.spyOn(console, 'info').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  /** A person in every participant's table, beside someone who stays: what the erasure must and must not touch. */
  async function seed() {
    return root.run(async (ctx) => {
      const now = Date.now()
      const user = (email: string, name: string) => ctx.db.insert('user', { name, email, emailVerified: true, createdAt: now, updatedAt: now, role: 'user', locale: 'de' })
      const gone = await user(GONE, 'Gone')
      const stays = await user('stays@example.com', 'Stays')
      const personal = await ctx.db.insert('organization', { name: 'Gone\'s workspace', slug: `personal-${gone.toLowerCase()}`, createdAt: now })
      const solo = await ctx.db.insert('organization', { name: 'Side project', slug: 'side-project', createdAt: now })
      const shared = await ctx.db.insert('organization', { name: 'Acme', slug: 'acme', createdAt: now })
      for (const [organizationId, userId, role] of [[personal, gone, 'owner'], [solo, gone, 'owner'], [shared, gone, 'admin'], [shared, stays, 'owner']] as const) {
        await ctx.db.insert('member', { organizationId, userId, role, createdAt: now })
      }
      for (const userId of [gone, stays]) {
        await ctx.db.insert('session', { userId, token: `token-${userId}`, createdAt: now, updatedAt: now, expiresAt: now + 86_400_000, ipAddress: '203.0.113.7', userAgent: 'Firefox' })
        await ctx.db.insert('account', { userId, accountId: userId, providerId: 'email-otp', createdAt: now, updatedAt: now })
        await ctx.db.insert('passkey', { userId, name: 'Laptop', publicKey: 'key', credentialID: `credential-${userId}`, counter: 0, deviceType: 'singleDevice', backedUp: false })
        // Its authenticator app, and a browser the app trusts, which holds the account's id as its value.
        await ctx.db.insert('twoFactor', { userId, secret: 'encrypted-secret', backupCodes: 'encrypted-codes', verified: true })
        await ctx.db.insert('verification', { identifier: `trust-device-${userId}`, value: userId, expiresAt: now + 86_400_000, createdAt: now, updatedAt: now })
      }
      await ctx.db.insert('verification', { identifier: `sign-in-otp-${GONE}`, value: 'hash', expiresAt: now + 600_000, createdAt: now, updatedAt: now })
      await ctx.db.insert('verification', { identifier: 'sign-in-otp-stays@example.com', value: 'hash', expiresAt: now + 600_000, createdAt: now, updatedAt: now })
      // An email change it started, its code keyed by the account and the new address.
      await ctx.db.insert('verification', { identifier: `change-email-otp-${gone}:new@example.com`, value: 'hash:0', expiresAt: now + 600_000, createdAt: now, updatedAt: now })
      await ctx.db.insert('invitation', { organizationId: shared, email: 'friend@example.com', role: 'member', status: 'pending', expiresAt: now + 86_400_000, createdAt: now, inviterId: gone })
      await ctx.db.insert('invitation', { organizationId: shared, email: GONE, role: 'member', status: 'accepted', expiresAt: now, createdAt: now, inviterId: stays })
      await ctx.db.insert('invitation', { organizationId: shared, email: 'next@example.com', role: 'member', status: 'pending', expiresAt: now + 86_400_000, createdAt: now, inviterId: stays })
      for (const entityId of [personal, solo, gone, shared]) {
        await ctx.db.insert('billingEntitlements', { userId: entityId, customerId: `cus-${entityId}`, activeProductIds: [], benefits: [], meters: [], updatedAt: now })
      }
      // The records of its own workspace, and of the one that stays.
      for (const entityId of [personal, shared]) {
        const of = (id: string) => `${id}-${entityId}`
        await ctx.db.insert('billingCustomers', { provider: 'polar', customerId: of('cus'), entityId, kind: 'workspace', createdAt: now })
        await ctx.db.insert('billingSubscriptions', { provider: 'polar', subscriptionId: of('sub'), entityId, customerId: of('cus'), productId: 'p', status: 'active', cancelAtPeriodEnd: false, currentPeriodStart: now, currentPeriodEnd: null, trialEnd: null, endedAt: null, amount: 900, currency: 'usd', pendingChange: null, resumesAt: null, free: false, activated: true, providerUpdatedAt: now, createdAt: now })
        await ctx.db.insert('billingPlannedChanges', { provider: 'polar', subscriptionId: of('sub'), entityId, fromProductId: 'p', productId: 'q', appliesAt: now })
        await ctx.db.insert('billingOrders', { provider: 'polar', orderId: of('ord'), entityId, customerId: of('cus'), productId: 'p', subscriptionId: of('sub'), checkoutId: null, reason: 'subscription_create', amount: 900, taxAmount: 0, currency: 'usd', periodStart: null, periodEnd: null, paidAt: now, metadata: {}, providerUpdatedAt: now, invoiceNumber: null, status: 'paid', refundedAmount: 0, announced: true })
        await ctx.db.insert('billingReversals', { provider: 'polar', refundId: of('ref'), kind: 'refund', orderId: of('ord'), status: 'succeeded', amount: 100, currency: 'usd', reason: null, createdAt: now, providerUpdatedAt: now, entityId, counted: 100 })
        await ctx.db.insert('billingCheckouts', { provider: 'polar', entityId, productId: 'p', key: 'k', fingerprint: 'f', status: 'completed', checkoutId: of('co'), createdAt: now, expiresAt: now })
        await ctx.db.insert('billingEffects', { effectId: of('fx'), kind: 'order.paid', provider: 'polar', entityId, data: {}, status: 'done', attempts: 1, nextAttemptAt: now, createdAt: now, doneAt: now })
      }
      await ctx.db.insert('billingSubscriptionChanges', { subscriptionId: 'sub_1', userId: personal, pendingChange: null, resumesAt: null, modifiedAt: now })
      await ctx.db.insert('billingDiscountAttempts', { userId: personal, refused: 1, windowStart: now })
      await ctx.db.insert('billingQuotaKeys', { userId: personal, key: 'projects' })
      await ctx.db.insert('billingTrials', { ownerUserId: gone, entityId: personal, used: true, at: now })
      for (const [userId, entityId] of [[gone, personal], [stays, shared]] as const) await ctx.db.insert('billingFreeMonths', { userId, entityId, month: '2026-01' })
      // The welcome credits its personal workspace got, under the digest of its address, and the ones the shared workspace got.
      await ctx.db.insert('billingWelcomes', { address: 'digest-of-gone', entityId: personal, at: now })
      await ctx.db.insert('billingWelcomes', { address: 'digest-of-stays', entityId: shared, at: now })
      const bought = await ctx.db.insert('billingGifts', { recipientEmail: 'friend@example.com', purchaserUserId: gone, purchaserEmail: GONE, purchaserName: 'Gone', productIds: ['p'], message: 'For you', status: 'paid', purchaserEntityId: personal, createdAt: now })
      const received = await ctx.db.insert('billingGifts', { recipientEmail: GONE, purchaserUserId: stays, purchaserEmail: 'stays@example.com', purchaserName: 'Stays', productIds: ['p'], message: 'Enjoy', status: 'claimed', claimingUserId: gone, claimedByUserId: gone, claimedEntityId: personal, createdAt: now })
      const itsStream = await ctx.db.insert('aiStreams', { status: 'streaming' })
      await ctx.db.insert('aiStreamText', { streamId: itsStream, order: 0, text: `Hello ${GONE}` })
      await ctx.db.insert('aiRequests', { streamId: itsStream, name: 'chat', entityId: personal, userId: gone, args: '{"prompt":"hi"}', cost: 1, externalId: 'x', status: 'reserved', createdAt: now })
      for (const userId of [gone, stays]) {
        await ctx.db.insert('knownDevices', { userId, fingerprint: `fp-${userId}`, device: 'kind', browser: 'Firefox', os: 'Linux', firstSeenAt: now, lastSeenAt: now, alertedAt: now, sessionId: `session-${userId}` })
      }
      await ctx.db.insert('suppressions', { email: GONE, origin: 'bounce', suppressedAt: now, changedAt: now })
      await ctx.db.insert('suppressions', { email: 'stays@example.com', origin: 'complaint', suppressedAt: now, changedAt: now })
      // What its AI calls cost: billed to itself (`billTo: 'user'`), to a workspace that goes and to one that stays, a job its workspace ran with no member, and a chat the app pays for.
      const costs = { day: 0, usd: 0.01, input: 10, output: 10, cached: 0, runs: 1 }
      // What the safety classifier flagged: in its content, in a workspace that goes with it, and another person's.
      const flag = { categories: ['S10'], blocked: true, escalate: false, model: 'meta-llama/llama-guard-4-12b', expiresAt: now + 86_400_000 }
      await ctx.db.insert('aiFlags', { ...flag, userId: gone, owner: shared, subject: 'strip-1', stage: 'title' })
      await ctx.db.insert('aiFlags', { ...flag, owner: personal, stage: 'job' })
      await ctx.db.insert('aiFlags', { ...flag, userId: stays, owner: shared, stage: 'title' })
      // On legal hold: child sexual exploitation refused, in its content, and an escalation in its own workspace.
      await ctx.db.insert('aiFlags', { ...flag, categories: ['S4'], userId: gone, owner: shared, subject: 'strip-2', stage: 'upload', legalHold: true })
      await ctx.db.insert('aiFlags', { ...flag, escalate: true, owner: personal, stage: 'job', legalHold: true })
      await ctx.db.insert('aiCosts', { ...costs, who: gone, owner: gone })
      await ctx.db.insert('aiCosts', { ...costs, day: 86_400_000, who: gone, owner: personal })
      await ctx.db.insert('aiCosts', { ...costs, day: 172_800_000, who: gone, owner: shared })
      await ctx.db.insert('aiCosts', { ...costs, who: personal, owner: personal })
      await ctx.db.insert('aiCosts', { ...costs, day: 259_200_000, who: gone, owner: 'app' })
      // The proofs of a renewal's consent and of a withdrawal: the account's, billed to itself and to its workspace, and one its workspace's checkout kept with no account.
      const consent = { productId: 'p', amount: 900, currency: 'usd', interval: 'month', intervalCount: 1, createdAt: now, consentedAt: now }
      await ctx.db.insert('billingRenewalConsents', { ...consent, checkoutId: 'co_1', entityId: gone, userId: gone })
      await ctx.db.insert('billingRenewalConsents', { ...consent, checkoutId: 'co_2', entityId: personal })
      await ctx.db.insert('billingWithdrawals', { entityId: personal, subscriptionId: 'sub_1', userId: gone, productId: 'p', at: now })
      // Cancellations from the cancel page: of its own plan, of nothing anybody could find, and one a colleague sent for the workspace that goes.
      const cancellation = { kind: 'cause' as const, reason: 'Gone was never told of the price.', locale: 'de', receivedAt: now }
      await ctx.db.insert('billingCancellations', { ...cancellation, name: 'Gone', email: GONE, contract: 'Gone\'s Studio plan', userId: gone, entityId: personal, subscriptionId: 'sub_1', productId: 'p', scheduled: true, endsAt: now, settledAt: now })
      await ctx.db.insert('billingCancellations', { ...cancellation, name: 'Gone', email: GONE, contract: 'Another plan', left: 'no_plan', settledAt: now })
      await ctx.db.insert('billingCancellations', { ...cancellation, name: 'Stays', email: 'stays@example.com', contract: 'The team plan', userId: stays, entityId: personal, settledAt: now })
      await ctx.db.insert('auditEvents', { type: 'auth.signed_in', actorId: gone, subjectId: gone, at: now })
      await ctx.db.insert('auditEvents', { type: 'workspace.member_removed', actorId: gone, subjectId: stays, entityId: shared, at: now })
      await ctx.db.insert('auditEvents', { type: 'billing.order_paid', entityId: solo, data: { amount: 900, currency: 'usd' }, at: now })
      // Its inbox, and a notification it caused in someone else's.
      await ctx.db.insert('notifications', { userId: gone, type: 'billing.credits_low', eventId: 'evt1', entityId: solo, channels: ['app'], at: now })
      await ctx.db.insert('notifications', { userId: stays, type: 'workspace.member_removed', eventId: 'evt2', actorId: gone, entityId: shared, channels: ['app'], at: now })
      await ctx.db.insert('flagOverrides', { key: 'newEditor', override: { users: [gone, stays] }, updatedAt: now })
      // The ledger: rows of the account, a row kept by a hash of its address, and another person's.
      await ctx.db.insert('consents', { userId: gone, kind: 'terms', version: '2026-10-01', granted: true, at: now, source: 'sign-up' })
      await ctx.db.insert('consents', { emailHash: await addressDigest(GONE), kind: 'launch-news', version: 'waitlist', granted: true, at: now, source: 'waitlist' })
      await ctx.db.insert('consents', { userId: stays, kind: 'terms', version: '2026-10-01', granted: true, at: now, source: 'sign-up' })
      // What it sent through the contact form and by email to the app, a stranger's message, and the reply addresses made for it.
      await ctx.db.insert('contactMessages', { ref: 'aaaaaaaaaaaa', userId: gone, name: 'Gone', email: GONE, message: 'Please delete my gallery.', sentAt: now, delivery: 'support' })
      await ctx.db.insert('contactMessages', { ref: 'bbbbbbbbbbbb', name: 'Gone', email: GONE, message: 'A message sent before it had an account.', sentAt: now, delivery: 'kept' })
      await ctx.db.insert('contactMessages', { ref: 'cccccccccccc', userId: stays, name: 'Stays', email: 'stays@example.com', message: 'Another person writes in.', sentAt: now, delivery: 'kept' })
      await ctx.db.insert('inboundMessages', { emailId: 'em_1', route: 'reply', to: 'reply-aaaaaaaaaaaaaaaa@in.example.com', from: GONE, replyTo: [], subject: 'Re: comment', text: 'I agree', attachments: [], receivedAt: now, userId: gone, thread: 'strip:1' })
      await ctx.db.insert('inboundMessages', { emailId: 'em_2', route: 'support', to: 'support@example.com', from: GONE, replyTo: [], subject: 'Question', text: 'Where is it?', attachments: [], receivedAt: now, threadId: 'th_1' })
      await ctx.db.insert('inboundMessages', { emailId: 'em_3', route: 'support', to: 'support@example.com', from: 'stays@example.com', replyTo: [], subject: 'Hello', text: 'Hi', attachments: [], receivedAt: now, userId: stays, threadId: 'th_2' })
      await ctx.db.insert('replyAddresses', { token: 'aaaaaaaaaaaaaaaa', userId: gone, thread: 'strip:1', createdAt: now })
      await ctx.db.insert('replyAddresses', { token: 'bbbbbbbbbbbbbbbb', userId: stays, thread: 'strip:1', createdAt: now })
      await ctx.db.insert('secretOutbox', { message: { to: GONE, from: 'app@example.com', subject: 'Your code', text: '123456' }, attempts: 0, nextAttemptAt: now, generation: 1, expiresAt: now + 600_000 })
      await ctx.db.insert('heldEmails', { message: { to: GONE, subject: 'Strip tips', html: '<p>Hi</p>' }, from: 'tips@example.com', email: GONE, deliverAt: now + 3_600_000 })
      const storageId = await ctx.storage.store(new Blob(['{}']))
      const exportId = await ctx.db.insert('accountExports', { userId: gone, storageId, createdAt: now, expiresAt: now + ACCOUNT_EXPORT_LINK_MS })
      const partId = await ctx.storage.store(new Blob(['zip']))
      await ctx.db.insert('accountExportParts', { exportId, userId: gone, storageId: partId, bytes: 3, files: 1, createdAt: now })
      // A deletion waiting out its grace period, with the hash of its keep token.
      await ctx.db.insert('accountDeletions', { userId: gone, requestedAt: now, deletesAt: now + 86_400_000, tokenHash: 'hash-of-the-keep-token' })
      // The content duties: a strip it reported in a click and sent a notice about from its address, which it
      // decided and flagged as an administrator; a decision on its own strip with its appeal; and a stranger's notice.
      const subject = await ctx.db.insert('reportSubjects', { table: 'strips', subjectId: 'strip-1', status: 'hidden', open: 0, crime: { at: now, by: gone, note: 'A threat.' }, updatedAt: now })
      await ctx.db.insert('reports', { subject, kind: 'report', reason: 'abuse', details: 'Gone finds it cruel.', reporterId: gone, status: 'closed', outcome: 'hidden', createdAt: now, closedAt: now })
      await ctx.db.insert('reports', { subject, kind: 'notice', reason: 'intimate', details: 'It shows a photo of me.', url: 'https://app.example.com/strips/strip-1', notifier: { name: 'Gone', email: GONE, locale: 'de' }, signature: 'Gone Person', status: 'closed', outcome: 'hidden', crime: { at: now, by: gone }, createdAt: now, closedAt: now })
      await ctx.db.insert('reports', { kind: 'notice', reason: 'illegal', details: 'It names my street.', url: 'https://app.example.com/strips/strip-2', notifier: { name: 'Friend', email: 'friend@example.com' }, status: 'open', createdAt: now })
      const decided = await ctx.db.insert('reportDecisions', { subject, action: 'hidden', reason: 'An intimate image shared without consent.', ground: 'illegal', by: gone, at: now, authorId: stays, appealTokenHash: 'hash-of-an-appeal-token' })
      const onItsStrip = await ctx.db.insert('reportDecisions', { subject, action: 'hidden', reason: 'Harassment, which section 4 of the terms forbids.', ground: 'terms', by: stays, at: now, authorId: gone, appealTokenHash: 'hash-of-its-appeal-token' })
      await ctx.db.insert('reportAppeals', { decision: decided, text: 'The photo is mine to share.', status: 'upheld', reason: 'It was shared without consent.', by: gone, createdAt: now, closedAt: now })
      await ctx.db.insert('reportAppeals', { decision: onItsStrip, text: 'Gone appeals: the strip is my own.', status: 'open', createdAt: now })
      await ctx.db.insert('blockedFiles', { sha256: 'a'.repeat(64), decision: decided, at: now })
      // The guest tries of the browser it signed up in, another browser's, and the referral tally it kept as a referrer.
      await ctx.db.insert('guestTries', { visitor: 'visitor-of-gone', done: 1, lastAt: now, userId: gone })
      await ctx.db.insert('guestTries', { visitor: 'visitor-of-stays', done: 1, lastAt: now, userId: stays })
      // Someone its workspace invitation let in while the app was closed.
      await ctx.db.insert('accessRedemptions', { userId: stays, ticket: 'workspace-invitation', inviterId: gone, at: now })
      await ctx.db.insert('referralTallies', { referrerId: gone, referrals: 2, rewarded: 1 })
      // Where each workspace has its events sent, and one event sent there.
      for (const workspaceId of [personal, shared]) {
        const endpointId = await ctx.db.insert('outgoingEndpoints', { workspaceId, url: `https://${workspaceId === shared ? 'acme' : 'gone'}.com/in`, events: [], secret: 'whsec_c2VjcmV0' })
        await ctx.db.insert('outgoingLines', { endpointId, taken: [], failures: 0 })
        const eventId = await ctx.db.insert('outgoingEvents', { workspaceId, type: 'strip.finished', body: JSON.stringify({ by: workspaceId === shared ? stays : gone }), deliveries: 1 })
        await ctx.db.insert('outgoingDeliveries', { endpointId, eventId, type: 'strip.finished', status: 'delivered', tries: 1, attempts: [] })
      }
      return { gone, stays, personal, solo, shared, bought, received, storageId, partId, decided, onItsStrip }
    })
  }

  /** Every row of every table of the component. */
  const everything = () => root.run(async ctx => Object.fromEntries(await Promise.all(Object.keys(schema.tables).map(async table => [table, await ctx.db.query(table as 'user').collect()] as const))))

  /** The alerts raised so far, as they are handed over. */
  const alertsRaised = () => root.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.name.includes('alerts')).map(job => (job.args[0] as { alert: { key: string } }).alert))

  const erase = async (target: { userId?: string, email?: string, workspaceId?: string }) => {
    const plan = await root.mutation(api.account.forget, target)
    await root.finishAllScheduledFunctions(() => vi.runAllTimers())
    return plan
  }

  test('leaves nothing of the account in any table, and everyone else\'s rows as they were', async () => {
    const seeded = await seed()
    const plan = await erase({ userId: seeded.gone })
    expect(plan).toEqual({ deleted: expect.arrayContaining([seeded.personal, seeded.solo]), left: [seeded.shared], email: GONE })
    expect(plan.deleted).toHaveLength(2)

    const tables = await everything()
    // A billing entity's deletion mark names it for 30 days, so no free plan starts for it again: an id, nothing more.
    const marks = new Set(tables.billingDeletions!.map(row => (row as { entityId: string }).entityId))
    expect(marks).toEqual(new Set([seeded.personal, seeded.solo, seeded.gone]))
    for (const [table, rows] of Object.entries(tables)) {
      if (table === 'billingDeletions') continue
      const text = JSON.stringify(rows)
      expect(text, `${table} still holds the account's id`).not.toContain(seeded.gone)
      expect(text, `${table} still holds the account's address`).not.toContain(GONE)
      expect(text, `${table} still names a workspace that went with it`).not.toContain(`"${seeded.personal}"`)
    }
    // The export's file went with its record, and so did its zip parts and the waiting deletion.
    expect(await root.run(ctx => ctx.storage.get(seeded.storageId))).toBeNull()
    expect(await root.run(ctx => ctx.storage.get(seeded.partId))).toBeNull()
    expect(tables.accountDeletions).toEqual([])

    // Everyone else's rows stay: the other account, the shared workspace and its trail.
    expect(tables.user!.map(row => (row as { email: string }).email)).toEqual(['stays@example.com'])
    expect(tables.organization!.map(row => (row as { slug: string }).slug)).toEqual(['acme'])
    expect(tables.member).toEqual([expect.objectContaining({ userId: seeded.stays, organizationId: seeded.shared })])
    expect(tables.invitation!.map(row => (row as { email: string }).email)).toEqual(['next@example.com'])
    expect(tables.flagOverrides).toEqual([expect.objectContaining({ override: { users: [seeded.stays] } })])
    expect(tables.consents).toEqual([expect.objectContaining({ userId: seeded.stays, kind: 'terms' })])
    expect(tables.guestTries).toEqual([expect.objectContaining({ visitor: 'visitor-of-stays', userId: seeded.stays })])
    expect(tables.referralTallies).toEqual([])
    expect(tables.outgoingEndpoints).toEqual([expect.objectContaining({ workspaceId: seeded.shared })])
    for (const table of ['outgoingLines', 'outgoingEvents', 'outgoingDeliveries']) expect(tables[table], table).toHaveLength(1)
    expect(tables.accessRedemptions).toEqual([expect.objectContaining({ userId: seeded.stays, ticket: 'workspace-invitation' })])
    // The flags on legal hold stay until they expire, the account and its own workspace under the pseudonym.
    expect(tables.aiFlags).toEqual([
      expect.objectContaining({ userId: seeded.stays, owner: seeded.shared }),
      expect.objectContaining({ userId: expect.stringMatching(/^erased:/), owner: seeded.shared, subject: 'strip-2', categories: ['S4'], legalHold: true }),
      expect.objectContaining({ owner: expect.stringMatching(/^erased:/), escalate: true, legalHold: true }),
    ])
    expect(tables.contactMessages).toEqual([expect.objectContaining({ ref: 'cccccccccccc', userId: seeded.stays })])
    expect(tables.inboundMessages).toEqual([expect.objectContaining({ emailId: 'em_3', userId: seeded.stays })])
    expect(tables.replyAddresses).toEqual([expect.objectContaining({ token: 'bbbbbbbbbbbbbbbb', userId: seeded.stays })])
    expect(tables.billingEntitlements!.map(row => (row as { userId: string }).userId)).toEqual([seeded.shared])
    for (const table of ['billingCustomers', 'billingSubscriptions', 'billingPlannedChanges', 'billingOrders', 'billingReversals', 'billingCheckouts', 'billingEffects']) {
      expect(tables[table]!.map(row => (row as { entityId: string }).entityId), table).toEqual([seeded.shared])
    }
    expect(tables.billingFreeMonths).toEqual([expect.objectContaining({ userId: seeded.stays, entityId: seeded.shared })])
    // A welcome grant keeps its digest, so signing up again gets none, and no longer names the workspace it went to.
    expect(tables.billingWelcomes).toEqual([expect.objectContaining({ address: 'digest-of-gone', entityId: '' }), expect.objectContaining({ address: 'digest-of-stays', entityId: seeded.shared })])
    expect(tables.notifications).toEqual([expect.objectContaining({ userId: seeded.stays, type: 'workspace.member_removed', actorId: expect.stringMatching(/^erased:/) })])
    expect(tables.auditEvents).toEqual([expect.objectContaining({ type: 'workspace.member_removed', entityId: seeded.shared, subjectId: seeded.stays, actorId: expect.stringMatching(/^erased:/) })])
    // A gift is a record of a payment: it stays, neither name nor address of the account in it.
    const gifts = tables.billingGifts as Array<Record<string, unknown>>
    expect(gifts.find(gift => gift._id === seeded.bought)).toMatchObject({ purchaserUserId: expect.stringMatching(/^erased:/), recipientEmail: 'friend@example.com' })
    expect(gifts.find(gift => gift._id === seeded.bought)).not.toHaveProperty('purchaserName')
    expect(gifts.find(gift => gift._id === seeded.received)).toMatchObject({ recipientEmail: expect.stringMatching(/^erased:/), purchaserUserId: seeded.stays, claimedByUserId: expect.stringMatching(/^erased:/) })
    expect(gifts.find(gift => gift._id === seeded.received)).not.toHaveProperty('message')
    // What its AI calls cost stays in the totals, under the pseudonym, and so do the proofs the law asks to keep.
    expect(tables.aiCosts).toHaveLength(5)
    expect(tables.aiCosts!.find(row => (row as { day: number }).day === 172_800_000)).toMatchObject({ who: expect.stringMatching(/^erased:/), owner: seeded.shared })
    expect(tables.aiCosts!.find(row => (row as { day: number }).day === 259_200_000)).toMatchObject({ who: expect.stringMatching(/^erased:/), owner: 'app' })
    expect(tables.billingRenewalConsents).toEqual([expect.objectContaining({ checkoutId: 'co_1', entityId: expect.stringMatching(/^erased:/), userId: expect.stringMatching(/^erased:/) }), expect.objectContaining({ checkoutId: 'co_2', entityId: expect.stringMatching(/^erased:/) })])
    expect(tables.billingWithdrawals).toEqual([expect.objectContaining({ subscriptionId: 'sub_1', entityId: expect.stringMatching(/^erased:/), userId: expect.stringMatching(/^erased:/) })])
    // A cancellation keeps its dates and what became of it, and loses what the person wrote; another person's keeps their words.
    const erased = expect.stringMatching(/^erased:/)
    expect(tables.billingCancellations).toEqual([
      { _id: expect.any(String), _creationTime: expect.any(Number), kind: 'cause', name: erased, email: erased, contract: '', userId: erased, entityId: erased, subscriptionId: 'sub_1', productId: 'p', scheduled: true, endsAt: expect.any(Number), receivedAt: expect.any(Number), settledAt: expect.any(Number) },
      { _id: expect.any(String), _creationTime: expect.any(Number), kind: 'cause', name: erased, email: erased, contract: '', left: 'no_plan', receivedAt: expect.any(Number), settledAt: expect.any(Number) },
      expect.objectContaining({ name: 'Stays', email: 'stays@example.com', contract: 'The team plan', userId: seeded.stays, entityId: erased }),
    ])
    // The content duties' records stay, and lose the person: the same pseudonym in every row.
    const alias = (tables.auditEvents![0] as { actorId: string }).actorId
    expect(tables.reports).toEqual([
      expect.objectContaining({ kind: 'report', reason: 'abuse', reporterId: alias, outcome: 'hidden' }),
      expect.objectContaining({ kind: 'notice', reason: 'intimate', details: 'It shows a photo of me.', url: 'https://app.example.com/strips/strip-1', outcome: 'hidden', crime: { at: expect.any(Number), by: alias } }),
      expect.objectContaining({ kind: 'notice', details: 'It names my street.', notifier: { name: 'Friend', email: 'friend@example.com' } }),
    ])
    expect(tables.reports![0]).not.toHaveProperty('details')
    expect(tables.reports![1]).not.toHaveProperty('notifier')
    expect(tables.reports![1]).not.toHaveProperty('signature')
    expect(tables.reportSubjects).toEqual([expect.objectContaining({ status: 'hidden', crime: { at: expect.any(Number), by: alias, note: 'A threat.' } })])
    expect(tables.reportDecisions).toEqual([
      expect.objectContaining({ _id: seeded.decided, reason: 'An intimate image shared without consent.', ground: 'illegal', by: alias, authorId: seeded.stays, appealTokenHash: 'hash-of-an-appeal-token' }),
      expect.objectContaining({ _id: seeded.onItsStrip, reason: 'Harassment, which section 4 of the terms forbids.', by: seeded.stays, authorId: alias }),
    ])
    expect(tables.reportAppeals).toEqual([
      expect.objectContaining({ decision: seeded.decided, text: 'The photo is mine to share.', status: 'upheld', reason: 'It was shared without consent.', by: alias }),
      expect.objectContaining({ decision: seeded.onItsStrip, status: 'open' }),
    ])
    expect(tables.reportAppeals![1]).not.toHaveProperty('text')
    expect(tables.blockedFiles).toEqual([expect.objectContaining({ sha256: 'a'.repeat(64), decision: seeded.decided })])
    // The other account's devices and suppression stay.
    expect(tables.knownDevices).toEqual([expect.objectContaining({ userId: seeded.stays })])
    expect(tables.suppressions).toEqual([expect.objectContaining({ email: 'stays@example.com' })])
    expect(JSON.stringify([tables.reports, tables.reportSubjects, tables.reportDecisions, tables.reportAppeals])).not.toContain('Gone')
    // Its own row goes last, with the address it held.
    expect(tables.accountErasures).toEqual([])
  })

  test('leaves nothing of a deleted workspace in any table, and its members\' own rows as they were', async () => {
    const { gone, stays, shared, personal } = await seed()
    await root.run(async (ctx) => {
      const now = Date.now()
      const itsStream = await ctx.db.insert('aiStreams', { status: 'done' })
      await ctx.db.insert('aiStreamText', { streamId: itsStream, order: 0, text: `Hello ${shared}` })
      await ctx.db.insert('aiRequests', { streamId: itsStream, name: 'chat', entityId: shared, userId: stays, args: '{"prompt":"hi"}', cost: 1, externalId: 'y', status: 'reserved', createdAt: now })
      await ctx.db.insert('billingRenewalConsents', { checkoutId: 'co_3', entityId: shared, userId: stays, productId: 'p', amount: 900, currency: 'usd', interval: 'month', intervalCount: 1, createdAt: now, consentedAt: now })
      await ctx.db.insert('inboundMessages', { emailId: 'em_9', route: 'workspace', to: 'acme@in.example.com', from: 'client@example.com', replyTo: [], subject: 'Hello', attachments: [], receivedAt: now, workspaceId: shared })
      await ctx.db.insert('flagOverrides', { key: 'beta', override: { workspaces: [shared, personal] }, updatedAt: now })
      await ctx.db.insert('files', { storageId: await ctx.storage.store(new Blob(['x'])), userId: stays, workspaceId: shared, holder: shared, contentType: 'text/plain', status: 'ready', size: 1, createdAt: now } as never)
      for (const organizationId of [shared, personal]) await ctx.db.insert('organizationRole', { organizationId, role: `role-${organizationId}`, name: 'Editor', permissions: ['strips:publish'], permission: '{}', createdAt: now })
    })
    const before = await everything()
    expect(await erase({ workspaceId: shared })).toEqual({ deleted: [shared], left: [] })

    const after = await everything()
    expect(after.billingDeletions).toEqual([expect.objectContaining({ entityId: shared })])
    // Its members' streams for it went, text and all; the one another workspace paid for stays.
    for (const table of ['aiRequests', 'aiStreams', 'aiStreamText']) expect(after[table], table).toHaveLength(1)
    for (const [table, rows] of Object.entries(after)) {
      // What a member's own AI calls cost stays with the member, under the id of whoever paid.
      if (!['billingDeletions', 'aiCosts'].includes(table)) expect(JSON.stringify(rows), `${table} still names the workspace`).not.toContain(shared)
    }
    expect(after.organizationRole).toEqual([expect.objectContaining({ organizationId: personal, name: 'Editor' })])
    // Its members keep their accounts, their own workspaces and what is theirs.
    for (const table of ['user', 'session', 'passkey', 'consents', 'contactMessages', 'accountExports', 'accountDeletions'] as const) expect(after[table], table).toEqual(before[table])
    expect(after.member!.map(row => (row as { userId: string }).userId)).toEqual([gone, gone])
    expect(after.flagOverrides!.map(row => (row as { override: unknown }).override)).toEqual([{ users: [gone, stays] }, { workspaces: [personal] }])
    // The free month a personal workspace took stays its person's, so deleting it brings no other one.
    expect(after.billingFreeMonths).toEqual([expect.objectContaining({ userId: gone, entityId: personal }), expect.objectContaining({ userId: stays, entityId: '', month: '2026-01' })])
    // The proof the law asks for stays under the pseudonym, with the person who gave it.
    expect(after.billingRenewalConsents!.at(-1)).toMatchObject({ checkoutId: 'co_3', entityId: expect.stringMatching(/^erased:/), userId: stays })
    await expect(root.mutation(api.account.forget, { workspaceId: shared, userId: gone })).rejects.toThrow('`workspaceId` alone')
  })

  test('becomes the pseudonym in the billing records of a workspace that stays, however many it opened', async () => {
    const { gone, stays, shared } = await seed()
    const tables = ['billingCheckouts', 'billingOrders', 'billingReversals', 'billingEffects'] as const
    const count = 450
    const before = await everything()
    await root.run(async (ctx) => {
      for (let index = 0; index < count; index++) {
        const of = { provider: 'polar' as const, entityId: shared }
        const openedBy = index === 0 ? stays : gone
        await ctx.db.insert('billingCheckouts', { ...of, productId: 'p', key: `k-${index}`, fingerprint: 'f', status: 'completed', createdAt: index, expiresAt: index, openedBy })
        await ctx.db.insert('billingOrders', { ...of, orderId: `o-${index}`, customerId: 'c', productId: 'p', subscriptionId: null, checkoutId: null, reason: 'purchase', amount: 900, taxAmount: 0, currency: 'usd', periodStart: null, periodEnd: null, invoiceNumber: null, paidAt: index, metadata: { openedBy, utm_source: 'launch' }, openedBy, providerUpdatedAt: index, status: 'paid', refundedAmount: 0, announced: true })
        await ctx.db.insert('billingReversals', { ...of, refundId: `r-${index}`, kind: 'refund', orderId: `o-${index}`, status: 'succeeded', amount: 100, currency: 'usd', reason: null, createdAt: index, providerUpdatedAt: index, counted: 100, requestedBy: openedBy })
        await ctx.db.insert('billingEffects', { ...of, effectId: `checkout.abandoned:k-${index}`, kind: 'checkout.abandoned', data: { productId: 'p', openedBy }, status: 'done', attempts: 1, nextAttemptAt: index, createdAt: index, doneAt: index })
      }
    })
    const plan = await erase({ userId: gone })
    expect(plan.left).toEqual([shared])

    const after = await everything()
    const alias = (after.auditEvents![0] as { actorId: string }).actorId
    expect(alias).toMatch(/^erased:/)
    for (const table of tables) {
      const ids = new Set(before[table]!.map(row => row._id as string))
      const rows = after[table]!.filter(row => !ids.has(row._id)) as unknown as Array<{ openedBy?: string, requestedBy?: string, metadata?: Record<string, string>, data?: Record<string, unknown> }>
      const actors = rows.map(row => [...new Set([row.openedBy, row.requestedBy, row.metadata?.openedBy, row.data?.openedBy].filter(id => id !== undefined))])
      expect(actors, table).toEqual([[stays], ...Array.from({ length: count - 1 }, () => [alias])])
      // The record stays whole beside it.
      expect(rows.every(row => row.metadata === undefined || row.metadata.utm_source === 'launch'), table).toBe(true)
      expect(rows.every(row => row.data === undefined || row.data.productId === 'p'), table).toBe(true)
    }
  })

  test('registers every table of the component as a participant, or as holding nothing of a person', () => {
    const covered = new Set<string>(Object.values(ACCOUNT_DATA_SOURCES).flatMap(source => source.where === 'component' ? [...source.tables] : []))
    for (const table of Object.keys(schema.tables)) {
      expect(covered.has(table) || Object.hasOwn(NO_PERSONAL_DATA, table), `${table} is neither a participant nor known to hold nothing of a person`).toBe(true)
    }
  })

  describe('the content duties', () => {
    /** Who takes part in one decided case, by address; the notifier has no account. */
    const PEOPLE = { reporter: 'reporter@example.com', notifier: 'notifier@example.com', author: 'author@example.com', administrator: 'admin@example.com' } as const
    type Role = keyof typeof PEOPLE

    /**
     * One decided case: a report in a click and a notice about a strip, the
     * decision that hid it with the author's appeal, and the administrator
     * who decided it, flagged it as a suspected crime and answered the appeal.
     */
    const seedCase = () => root.run(async (ctx) => {
      const now = Date.now()
      const user = (email: string) => ctx.db.insert('user', { name: email.split('@')[0]!, email, emailVerified: true, createdAt: now, updatedAt: now, role: 'user' })
      const ids: Partial<Record<Role, string>> = { reporter: await user(PEOPLE.reporter), author: await user(PEOPLE.author), administrator: await user(PEOPLE.administrator) }
      const crime = { at: now, by: ids.administrator!, note: 'A threat.' }
      const subject = await ctx.db.insert('reportSubjects', { table: 'strips', subjectId: 'strip-1', status: 'hidden', open: 0, crime, updatedAt: now })
      await ctx.db.insert('reports', { subject, kind: 'report', reason: 'abuse', details: 'The reporter finds it cruel.', reporterId: ids.reporter!, status: 'closed', outcome: 'hidden', createdAt: now, closedAt: now })
      await ctx.db.insert('reports', { subject, kind: 'notice', reason: 'intimate', details: 'It shows a photo of me.', url: 'https://app.example.com/strips/strip-1', notifier: { name: 'Nora Notifier', email: PEOPLE.notifier, locale: 'de' }, signature: 'Nora Notifier', status: 'closed', outcome: 'hidden', crime, createdAt: now, closedAt: now })
      const decision = await ctx.db.insert('reportDecisions', { subject, action: 'hidden', reason: 'An intimate image shared without consent.', ground: 'illegal', by: ids.administrator!, at: now, authorId: ids.author!, appealTokenHash: 'hash-of-the-appeal-token' })
      await ctx.db.patch(subject, { decisionId: decision })
      await ctx.db.insert('reportAppeals', { decision, text: 'The strip is my own work.', status: 'upheld', reason: 'It was shared without consent.', by: ids.administrator!, createdAt: now, closedAt: now })
      await ctx.db.insert('blockedFiles', { sha256: 'a'.repeat(64), decision, at: now })
      return ids
    })

    /** The report tables, as one text and by table. */
    const reportTables = async () => {
      const tables = await everything()
      const rows = Object.fromEntries((['reportSubjects', 'reports', 'reportDecisions', 'reportAppeals', 'blockedFiles'] as const).map(table => [table, tables[table] as Array<Record<string, unknown>>]))
      return { rows, text: JSON.stringify(rows) }
    }

    test.each([
      ['reporter', ['The reporter finds it cruel.']],
      ['notifier', ['Nora Notifier', '"de"']],
      ['author', ['The strip is my own work.']],
      ['administrator', []],
    ] as const)('an erased %s leaves no personal field behind, and the decision records stay', async (role: Role, words: readonly string[]) => {
      const ids = await seedCase()
      const userId = ids[role]
      // The notifier has no account: an erasure by address alone reaches the notice.
      await erase(userId ? { userId } : { email: PEOPLE[role] })
      const { rows, text } = await reportTables()
      for (const gone of [PEOPLE[role], ...words, ...(userId ? [userId] : [])]) expect(text, `${gone} is still in the report tables`).not.toContain(gone)
      // Everyone else is still named where they were.
      for (const [other, id] of Object.entries(ids)) if (other !== role) expect(text).toContain(id)
      if (role !== 'notifier') expect(text).toContain(PEOPLE.notifier)
      // The case stays: both reports, the decision with its statement of reasons, the appeal's outcome, the flag and the blocked hash.
      expect(rows.reports).toEqual([expect.objectContaining({ kind: 'report', reason: 'abuse', outcome: 'hidden' }), expect.objectContaining({ kind: 'notice', reason: 'intimate', details: 'It shows a photo of me.', outcome: 'hidden' })])
      expect(rows.reportDecisions).toEqual([expect.objectContaining({ action: 'hidden', ground: 'illegal', reason: 'An intimate image shared without consent.', appealTokenHash: 'hash-of-the-appeal-token' })])
      expect(rows.reportAppeals).toEqual([expect.objectContaining({ status: 'upheld', reason: 'It was shared without consent.' })])
      expect(rows.reportSubjects).toEqual([expect.objectContaining({ status: 'hidden', crime: expect.objectContaining({ note: 'A threat.' }) })])
      expect(rows.blockedFiles).toHaveLength(1)
      // Where it was named, the pseudonym is now.
      if (userId) expect(text).toMatch(/"erased:[\da-f]{16}"/)
    })
  })

  test('is idempotent: run again for an account under way, it answers the same plan and erases once', async () => {
    const seeded = await seed()
    const first = await root.mutation(api.account.forget, { userId: seeded.gone })
    const again = await root.mutation(api.account.forget, { userId: seeded.gone })
    expect(again).toEqual(first)
    await root.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await root.mutation(api.account.forget, { userId: seeded.gone })).toEqual({ deleted: [], left: [] })
  })

  test('erases by address alone, for someone without an account', async () => {
    const seeded = await seed()
    const plan = await erase({ email: 'Friend@Example.com ' })
    expect(plan).toEqual({ deleted: [], left: [], email: 'friend@example.com' })
    const tables = await everything()
    expect(JSON.stringify(tables.invitation)).not.toContain('friend@example.com')
    expect(JSON.stringify(tables.billingGifts)).not.toContain('friend@example.com')
    // The notice it sent stays, to be decided, without its name or address.
    const notice = (tables.reports as Array<Record<string, unknown>>).find(row => row.url === 'https://app.example.com/strips/strip-2')
    expect(notice).toMatchObject({ kind: 'notice', reason: 'illegal', details: 'It names my street.', status: 'open' })
    expect(notice).not.toHaveProperty('notifier')
    expect(JSON.stringify(tables.reports)).toContain(GONE)
    // The account stays untouched.
    expect(tables.user).toHaveLength(2)
    expect(JSON.stringify(tables.billingGifts)).toContain(seeded.gone)
  })

  describe('an account that changed its address', () => {
    const NOW_AT = 'now@example.com'
    /** The account moves to another address, as Better Auth's route writes it. */
    const move = (userId: string, email: string) => root.mutation(api.adapter.updateOne, { input: { model: 'user', where: [{ field: '_id', value: userId }], update: { email } } } as never)

    /** What is kept by the address alone: its waitlist entry, and a pack sent to it that nobody claimed. */
    const seedAddress = (purchaserUserId: string) => root.run(async (ctx) => {
      const now = Date.now()
      await ctx.db.insert('waitlistEntries', { email: GONE, domain: 'example.com', status: 'admitted', source: 'form', answers: { team: '5' }, note: 'A friend of the team.', verifiedAt: now, admittedAt: now, boost: 0 })
      await ctx.db.insert('billingGifts', { recipientEmail: GONE, purchaserUserId, purchaserEmail: 'stays@example.com', productIds: ['p'], message: 'Unclaimed', status: 'paid', createdAt: now })
    })

    test('leaves nothing under the old address either', async () => {
      const seeded = await seed()
      await seedAddress(seeded.stays)
      await move(seeded.gone, NOW_AT)
      const plan = await erase({ userId: seeded.gone })
      expect(plan.email).toBe(NOW_AT)
      for (const [table, rows] of Object.entries(await everything())) {
        if (table === 'billingDeletions') continue
        for (const [what, value] of Object.entries({ 'id': seeded.gone, 'address': NOW_AT, 'old address': GONE, 'message': 'Unclaimed' })) {
          expect(JSON.stringify(rows), `${table} still holds the account's ${what}`).not.toContain(value)
        }
      }
    })

    test('exports what was kept under the old address, up to the day it moved', async () => {
      const seeded = await seed()
      await seedAddress(seeded.stays)
      await move(seeded.gone, NOW_AT)
      // The mailbox went to someone else since.
      vi.setSystemTime(Date.now() + 86_400_000)
      await root.run(ctx => ctx.db.insert('contactMessages', { ref: 'dddddddddddd', name: 'Next', email: GONE, message: 'From the next holder.', sentAt: Date.now(), delivery: 'kept' }))
      const data = await exportedAccount(root, api, seeded.gone) as Record<string, any>
      expect(data.formerEmails).toEqual([{ email: GONE, until: expect.any(Number) }])
      expect(data.waitlist).toEqual([expect.objectContaining({ email: GONE, answers: { team: '5' } })])
      expect(data.giftsReceived.map((gift: { message: string }) => gift.message)).toContain('Enjoy')
      expect(JSON.stringify(data.contactMessages)).toContain('A message sent before it had an account.')
      expect(JSON.stringify(data)).not.toContain('From the next holder.')
    })

    test('leaves an old address alone once another account holds it, in the erasure and in the export', async () => {
      const seeded = await seed()
      await seedAddress(seeded.stays)
      await move(seeded.gone, NOW_AT)
      await move(seeded.stays, GONE)
      const data = await exportedAccount(root, api, seeded.gone) as Record<string, any>
      expect(data.waitlist).toEqual([])
      await erase({ userId: seeded.gone })
      const tables = await everything()
      expect(tables.waitlistEntries).toHaveLength(1)
      expect(JSON.stringify(tables.billingGifts)).toContain('Unclaimed')
      // A gift the account claimed names it no longer, whoever holds the address.
      const claimed = (tables.billingGifts as Array<Record<string, unknown>>).find(row => row._id === seeded.received)
      expect(claimed).toMatchObject({ recipientEmail: expect.stringMatching(/^erased:/), claimedByUserId: expect.stringMatching(/^erased:/), claimedEntityId: expect.stringMatching(/^erased:/) })
      expect(claimed).not.toHaveProperty('message')
    })

    test('forgets no address that was never confirmed as the account\'s', async () => {
      const seeded = await seed()
      await seedAddress(seeded.stays)
      await root.run(ctx => ctx.db.patch('user', seeded.gone, { email: 'typo@example.com', emailVerified: false }))
      await move(seeded.gone, NOW_AT)
      await erase({ userId: seeded.gone })
      expect((await everything()).waitlistEntries).toHaveLength(1)
    })
  })

  test('marks each billing entity as deleting before anything else, so no free plan starts for it again', async () => {
    const seeded = await seed()
    await root.mutation(api.account.forget, { userId: seeded.gone })
    for (const entityId of [seeded.personal, seeded.solo, seeded.gone]) expect(await root.query(api.account.isDeleting, { entityId })).toBe(true)
    expect(await root.query(api.account.isDeleting, { entityId: seeded.shared })).toBe(false)
  })

  test('retries a participant that fails, then stops at it, logs account.erasure_failed, and resumes there when run again', async () => {
    const seeded = await seed()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const flags = vi.spyOn(ERASURE_PARTICIPANTS, 'flags').mockRejectedValue(new Error('poison row'))
    await erase({ userId: seeded.gone })
    expect(flags).toHaveBeenCalledTimes(ERASURE_ATTEMPTS)
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/^\[nuxt-backend\] account\.erasure_failed: .*flags participant after 5 tries/), expect.any(Error))
    expect(await root.query(api.account.failedErasures, {})).toEqual([expect.objectContaining({ userId: seeded.gone, step: 'flags', attempts: ERASURE_ATTEMPTS })])
    // Recorded for administrators: the account is gone, so the row names none.
    const failed = (await everything()).auditEvents!.filter(row => (row as { type: string }).type === 'account.erasure_failed')
    expect(failed).toEqual([expect.objectContaining({ data: { source: 'flags', attempts: ERASURE_ATTEMPTS } })])
    expect(failed[0]).not.toHaveProperty('subjectId')
    expect(await alertsRaised()).toEqual([expect.objectContaining({ kind: 'needs_attention', key: 'needs_attention:erasure', data: { cause: 'erasure' } })])
    expect(JSON.stringify(await alertsRaised())).not.toContain(seeded.gone)
    // The participants before it are done; the ones after it wait.
    expect((await everything()).user!.map(row => (row as { _id: string })._id)).toEqual([seeded.stays])
    flags.mockRestore()
    await erase({ userId: seeded.gone })
    expect(await root.query(api.account.failedErasures, {})).toEqual([])
    expect(JSON.stringify((await everything()).flagOverrides)).not.toContain(seeded.gone)
  })

  test('a provider part out of rounds raises the alert, and one that is tried again does not', async () => {
    const plan = { userId: 'u_gone', deleted: [], left: [], done: [], failed: ['billingCustomer'] }
    await root.mutation(api.erasures.keepFailure, { ...plan, rounds: LATE_ROUNDS })
    expect(await alertsRaised()).toEqual([])
    await root.mutation(api.erasures.keepFailure, { ...plan, rounds: LATE_ROUNDS + 1 })
    expect((await alertsRaised()).map(alert => alert.key)).toEqual(['needs_attention:erasure'])
    expect(JSON.stringify(await alertsRaised())).not.toContain('u_gone')
  })

  test('exports the gifts the recipient may see, and nothing of the purchaser\'s billing', async () => {
    const seeded = await seed()
    await root.run(async (ctx) => {
      const now = Date.now()
      const gift = { recipientEmail: GONE, purchaserUserId: seeded.stays, purchaserEmail: 'stays@example.com', purchaserName: 'Stays', productIds: ['p'], purchaserEntityId: 'entity-stays', billingCustomerId: 'cus_stays', billingOrderId: 'order-stays', giftProductId: 'prod-gift', amount: 900, currency: 'usd', createdAt: now }
      await ctx.db.insert('billingGifts', { ...gift, message: 'Open checkout', status: 'pending' })
      await ctx.db.insert('billingGifts', { ...gift, message: 'For your birthday', status: 'paid', paidAt: now, deliverAt: now + 86_400_000 })
      await ctx.db.insert('billingGifts', { ...gift, message: 'Refunded', status: 'refunded', refundedAt: now })
      await ctx.db.insert('billingGifts', { ...gift, message: 'Delivered', status: 'paid', paidAt: now, deliverAt: now - 1000, deliveredAt: now - 1000 })
    })
    const data = await exportedAccount(root, api, seeded.gone) as Record<string, any>
    expect(data.giftsReceived.map((gift: { message: string }) => gift.message).sort()).toEqual(['Delivered', 'Enjoy'])
    for (const field of ['purchaserUserId', 'purchaserEmail', 'purchaserEntityId', 'billingCustomerId', 'billingOrderId', 'giftProductId', 'discountId', 'amount', 'currency']) {
      for (const gift of data.giftsReceived) expect(gift).not.toHaveProperty(field)
    }
  })

  test('erases a code email waiting for the address however many others wait before it', async () => {
    const seeded = await seed()
    await root.run(async (ctx) => {
      const now = Date.now()
      const code = (to: string) => ({ message: { to, from: 'app@example.com', subject: 'Your code', text: '123456' }, attempts: 0, nextAttemptAt: now, generation: 1, expiresAt: now + 600_000 })
      for (let index = 0; index < 250; index++) await ctx.db.insert('secretOutbox', code(`someone-${index}@example.com`))
      await ctx.db.insert('secretOutbox', { ...code(GONE), recipient: GONE })
    })
    await erase({ userId: seeded.gone })
    expect(JSON.stringify(await root.run(ctx => ctx.db.query('secretOutbox').collect()))).not.toContain(GONE)
  })

  test('exports an administrator\'s visit and decisions without saying which administrator', async () => {
    const seeded = await seed()
    const now = Date.now()
    const { gone, stays: administrator } = seeded
    await root.run(async (ctx) => {
      await ctx.db.insert('session', { userId: gone, token: 'token-visit', createdAt: now, updatedAt: now, expiresAt: now + 1_800_000, ipAddress: '198.51.100.9', userAgent: 'AdminBrowser', impersonatedBy: administrator })
      for (const type of ['admin.impersonation_started', 'admin.user_banned', 'report.decided']) await ctx.db.insert('auditEvents', { type, actorId: administrator, subjectId: gone, at: now + 1 })
      await ctx.db.insert('auditEvents', { type: 'workspace.created', actorId: gone, impersonatorId: administrator, subjectId: gone, at: now + 2 })
      await ctx.db.insert('billingReversals', { provider: 'polar', refundId: 'ref-asked', kind: 'refund', orderId: 'ord-asked', status: 'succeeded', amount: 100, currency: 'usd', reason: null, createdAt: now, providerUpdatedAt: now, entityId: seeded.personal, counted: 100, requestedBy: administrator })
    })

    const data = await exportedAccount(root, api, gone) as Record<string, any>
    expect(data.sessions).toEqual([expect.objectContaining({ ipAddress: '203.0.113.7' })])
    expect(data.activity).toEqual([
      expect.objectContaining({ type: 'workspace.created', actorId: gone, impersonated: true }),
      ...['report.decided', 'admin.user_banned', 'admin.impersonation_started'].map(type => expect.objectContaining({ type, administrator: true })),
      expect.objectContaining({ type: 'auth.signed_in', actorId: gone, impersonated: false }),
    ])
    expect(data.billingReversals).toHaveLength(2)
    expect(JSON.stringify([data.sessions, data.activity, data.billingReversals])).not.toMatch(new RegExp(`${administrator}|198\\.51\\.100\\.9|AdminBrowser`))
  })

  test('exports what the component keeps of an account, never a token, a code or a key', async () => {
    const seeded = await seed()
    // A gift the account bought that its friend claimed: the friend's account and workspace stay theirs.
    await root.run(ctx => ctx.db.insert('billingGifts', { recipientEmail: 'claimed@example.com', purchaserUserId: seeded.gone, purchaserEmail: GONE, purchaserName: 'Gone', productIds: ['p'], message: 'Claimed', status: 'claimed', claimingUserId: seeded.stays, claimingEntityId: 'entity-stays', claimedByUserId: seeded.stays, claimedEntityId: 'entity-stays', createdAt: Date.now() }))
    await root.run(ctx => ctx.db.patch('user', seeded.gone, { passkeyOnly: true, recoveryCodeHash: 'hash-of-its-recovery-code' }))
    // A role the shared workspace made, which the account has there and an invitation of its own gives.
    await root.run(async (ctx) => {
      await ctx.db.insert('organizationRole', { organizationId: seeded.shared, role: 'role-made', name: 'Editor', permissions: ['strips:publish'], permission: '{}', createdAt: Date.now() })
      const holds = (await ctx.db.query('member').collect()).find(row => row.organizationId === seeded.shared && row.userId === seeded.gone)!
      const gives = (await ctx.db.query('invitation').collect()).find(row => row.inviterId === seeded.gone)!
      await ctx.db.patch('member', holds._id, { role: 'role-made' })
      await ctx.db.patch('invitation', gives._id, { role: 'role-made' })
    })
    // The row an account's last pruned device leaves: nothing to export.
    await root.run(async ctx => ctx.db.insert('knownDevices', { userId: seeded.gone, fingerprint: '', device: '', firstSeenAt: Number.MAX_SAFE_INTEGER, lastSeenAt: Number.MAX_SAFE_INTEGER }))
    const data = await exportedAccount(root, api, seeded.gone) as Record<string, any>
    expect(data.account).toMatchObject({ email: GONE, name: 'Gone', locale: 'de', passkeyOnly: true })
    expect(data.ownedAlone.sort()).toEqual([seeded.personal, seeded.solo].sort())
    expect(data.sessions).toEqual([expect.objectContaining({ ipAddress: '203.0.113.7', userAgent: 'Firefox' })])
    expect(data.workspaces.map((workspace: { slug: string }) => workspace.slug).sort()).toEqual(['acme', `personal-${seeded.gone.toLowerCase()}`, 'side-project'])
    // Its role by the name people call it, with what it lets them do.
    expect(data.workspaces.find((workspace: { slug: string }) => workspace.slug === 'acme')).toMatchObject({ role: 'Editor', permissions: ['strips:publish'] })
    expect(data.workspaces.find((workspace: { slug: string }) => workspace.slug === 'side-project')).not.toHaveProperty('permissions')
    expect(data.invitationsSent).toEqual([expect.objectContaining({ email: 'friend@example.com', role: 'Editor', permissions: ['strips:publish'] })])
    expect(data.invitationsReceived).toEqual([expect.objectContaining({ inviterId: seeded.stays })])
    expect(data.giftsBought).toEqual(expect.arrayContaining([expect.objectContaining({ recipientEmail: 'friend@example.com', message: 'For you' })]))
    expect(JSON.stringify(data.giftsBought)).not.toMatch(/claimedByUserId|claimedEntityId|claimingUserId|claimingEntityId|entity-stays/)
    expect(data.giftsReceived).toEqual([expect.objectContaining({ purchaserName: 'Stays', message: 'Enjoy' })])
    expect(data.giftsReceived[0]).not.toHaveProperty('purchaserEmail')
    expect(data.billingFreeMonths).toEqual([expect.objectContaining({ entityId: seeded.personal, month: '2026-01' })])
    expect(data.billing.map((row: { userId: string }) => row.userId).sort()).toEqual([seeded.personal, seeded.solo, seeded.gone].sort())
    expect(data.activity).toEqual([expect.objectContaining({ type: 'auth.signed_in' })])
    // The ledger: the account's rows, then what its address agreed to before it had an account.
    expect(data.consents).toEqual([{ kind: 'terms', version: '2026-10-01', granted: true, at: expect.any(Number), source: 'sign-up' }, { kind: 'launch-news', version: 'waitlist', granted: true, at: expect.any(Number), source: 'waitlist' }])
    // What it wrote to the team, and what it mailed the app, signed in or not: no reference and no reply token.
    expect(data.contactMessages.map((row: { message: string }) => row.message)).toEqual(['Please delete my gallery.', 'A message sent before it had an account.'])
    expect(data.contactMessages[0]).not.toHaveProperty('ref')
    expect(data.inboundMessages.map((row: { subject: string }) => row.subject)).toEqual(['Re: comment', 'Question'])
    expect(data).not.toHaveProperty('replyAddresses')
    expect(data.deletion).toEqual({ requestedAt: expect.any(Number), deletesAt: expect.any(Number) })
    // The notice sent from its address, without the name and signature somebody typed on it.
    expect(data.contentNotices).toEqual([expect.objectContaining({ reason: 'intimate', details: 'It shows a photo of me.', url: 'https://app.example.com/strips/strip-1' })])
    // The proofs of its renewal consents and its withdrawal, its devices without their hashes, and the bounce of its address.
    expect(data.billingRenewalConsents.map((row: { checkoutId: string }) => row.checkoutId)).toEqual(['co_1', 'co_2'])
    expect(data.billingWithdrawals).toEqual([expect.objectContaining({ subscriptionId: 'sub_1' })])
    expect(data.billingCancellations.map((row: { contract: string }) => row.contract).sort()).toEqual(['Another plan', 'Gone\'s Studio plan'])
    expect(data.knownDevices).toEqual([{ browser: 'Firefox', os: 'Linux', firstSeenAt: expect.any(Number), lastSeenAt: expect.any(Number), alertedAt: expect.any(Number) }])
    expect(data.emailSuppressions).toEqual([expect.objectContaining({ email: GONE, origin: 'bounce' })])
    // What it reported in a click, and the decision on its strip with its appeal: never who decided or a crime flag.
    expect(data.contentReports).toEqual([{ subject: { table: 'strips', id: 'strip-1' }, reason: 'abuse', details: 'Gone finds it cruel.', status: 'closed', outcome: 'hidden', createdAt: expect.any(Number), closedAt: expect.any(Number) }])
    expect(data.contentDecisions).toEqual([{ subject: { table: 'strips', id: 'strip-1' }, action: 'hidden', reason: 'Harassment, which section 4 of the terms forbids.', ground: 'terms', at: expect.any(Number), appeal: { text: 'Gone appeals: the strip is my own.', status: 'open', createdAt: expect.any(Number), reason: null, closedAt: null } }])
    const text = JSON.stringify(data)
    for (const secret of [`token-${seeded.gone}`, '"publicKey"', `credential-${seeded.gone}`, '"hash"', 'hash-of-the-keep-token', 'hash-of-its-appeal-token', 'hash-of-its-recovery-code', 'Gone Person', 'A threat.']) expect(text).not.toContain(secret)
    expect(await exportedAccount(root, api, 'nobody')).toBeNull()
  })

  /** What {@link seed} leaves out, because the erasure tests count exact rows: a row of the account in every participant left. */
  async function seedRest({ gone, stays, personal }: Awaited<ReturnType<typeof seed>>) {
    await root.run(async (ctx) => {
      const now = Date.now()
      await ctx.db.insert('accessAdmissions', { email: GONE, source: 'invitation', expiresAt: now, createdBy: stays, createdAt: now })
      await ctx.db.insert('accessRedemptions', { userId: gone, ticket: 'member', inviterId: stays, at: now })
      await ctx.db.insert('accessInvites', { kind: 'link', tokenHash: 'hash-of-a-ticket', label: 'member', maxUses: 3, uses: 1, holder: gone, createdAt: now })
      await ctx.db.insert('waitlistEntries', { email: GONE, domain: 'example.com', status: 'declined', source: 'form', answers: { team: '5' }, note: 'Looks like a bot.', declinedFor: 'abuse', verifiedAt: now, boost: 0 })
      await ctx.db.insert('billingSaveOffers', { entityId: personal, subscriptionId: 'sub_1', reason: 'too_expensive', offer: { kind: 'pause', months: 1 }, madeAt: now })
      const storageId = await ctx.storage.store(new Blob(['image']))
      await ctx.db.insert('files', { storageId, userId: gone, holder: gone, size: 5, status: 'ready', createdAt: now })
      await ctx.db.insert('shareLinks', { table: 'strips', rowId: 'strip-1', tokenHash: 'hash-of-a-share', sharedBy: gone, sharedAt: now })
      const keyId = await ctx.db.insert('apiKeys', { workspaceId: personal, name: 'Zapier', permissions: ['strips:read'], createdBy: gone, createdAt: now })
      await ctx.db.insert('apiKeySecrets', { keyId, hash: 'hash-of-an-api-key', start: 'app_live_ab', end: 'wxyz', createdAt: now })
      await ctx.db.insert('pushSubscriptions', { userId: gone, endpoint: 'https://push.example.com/secret-address', p256dh: 'push-key', auth: 'push-auth', at: now })
      await ctx.db.insert('notificationChoices', { userId: gone, type: 'billing.credits_low', channel: 'email', enabled: false, at: now })
      const contactId = await ctx.db.insert('emailContacts', { email: GONE, userId: gone, engagedAt: now })
      await ctx.db.insert('emailTopicChoices', { contactId, topic: 'tips', state: 'subscribed', source: 'settings', at: now })
      await ctx.db.insert('aiThreads', { threadId: 'thread-1', chat: 'assistant', owner: personal, userId: gone, title: 'Ideas', updatedAt: now, remove: 'handle-remove', read: 'handle-read' })
      await ctx.db.insert('jobs', { kind: 'strip', args: { prompt: 'A cat on the moon' }, owner: personal, userId: gone, status: 'done', rank: 0, score: 0, joinedAt: now, cost: 1, budgetCounted: 0, charged: true, refunded: false, attempts: 1, retries: 0, result: { url: 'https://app.example.com/cat.png' }, endedAt: now })
      await ctx.db.insert('lifecycleRuns', { userId: gone, email: GONE, flow: 'tips', step: 0, dueAt: now, state: 'sent', once: false })
      await ctx.db.insert('funnelPeople', { userId: gone, signedUpAt: now, week: 0, answer: 'friend' })
      await ctx.db.insert('agentConnections', { userId: gone, workspaceId: personal, app: { id: 'https://assistant.example/client.json', name: 'Desk Assistant', host: 'assistant.example' }, permissions: ['strips:read'], createdAt: now, lastUsedAt: now, expiresAt: now + 1000 })
      await ctx.db.insert('referralCodes', { code: 'GONE1', ownerKind: 'user', ownerId: gone, createdAt: now })
      await ctx.db.insert('aiDocuments', { store: 'docs', owner: personal, addedBy: gone, title: 'Handbook', status: 'ready', characters: 5, createdAt: now, remove: 'handle-remove', read: 'handle-read' })
    })
  }

  test('exports a part of every participant the inventory says it exports, and of no other', async () => {
    const seeded = await seed()
    await seedRest(seeded)
    const data = await exportedAccount(root, api, seeded.gone) as Record<string, any>
    const filled = new Set(Object.entries(EXPORT_SOURCES).filter(([part]) => Array.isArray(data[part]) ? data[part].length > 0 : data[part]).map(([, source]) => source))
    const component = Object.entries(ACCOUNT_DATA_SOURCES).filter(([, source]) => source.where === 'component')
    expect([...filled].sort()).toEqual(component.filter(([, source]) => source.exported).map(([key]) => key).sort())
    // Every part of the file is a participant's, and what stays out is said and why.
    expect(Object.keys(data).filter(part => !(part in EXPORT_SOURCES)).sort()).toEqual(['cut', 'ownedAlone'])
    for (const [key, source] of Object.entries(ACCOUNT_DATA_SOURCES)) if (!source.exported) expect(source.leftOut, `${key} is not exported, and the inventory doesn't say why`).toBeTruthy()
    expect(data.waitlist).toEqual([expect.objectContaining({ status: 'declined', answers: { team: '5' } })])
    expect(data.jobs).toEqual([expect.objectContaining({ kind: 'strip', input: { prompt: 'A cat on the moon' }, output: { url: 'https://app.example.com/cat.png' } })])
    expect(data.pushDevices).toEqual([{ service: 'push.example.com', at: expect.any(Number) }])
    const text = JSON.stringify(data)
    for (const secret of ['secret-address', 'push-key', 'push-auth', 'hash-of-a-ticket', 'hash-of-a-share', 'hash-of-an-api-key', 'wxyz', 'handle-remove', 'Looks like a bot.', `fp-${seeded.gone}`]) expect(text).not.toContain(secret)
  })

  test('exports every entry of a long list, and says how many it left out when the file is full', async () => {
    const { gone } = await seed()
    await root.run(async (ctx) => {
      const now = Date.now()
      for (let i = 0; i < 1100; i++) await ctx.db.insert('auditEvents', { type: 'auth.signed_in', actorId: gone, subjectId: gone, at: now + i })
      const subject = await ctx.db.insert('reportSubjects', { table: 'strips', subjectId: 'strip-9', status: 'open', open: 0, updatedAt: now })
      for (let i = 0; i < 250; i++) await ctx.db.insert('reports', { subject, kind: 'report', reason: 'spam', reporterId: gone, status: 'open', createdAt: now })
    })
    const data = await exportedAccount(root, api, gone) as Record<string, any>
    expect(data.activity).toHaveLength(1101)
    expect(data.contentReports).toHaveLength(251)
    expect(data.cut).toEqual([])

    const reader = exportReader(1000)
    const rows = Array.from({ length: 450 }, (_, i) => ({ text: `Entry ${i}`.padEnd(80, '.') }))
    const kept = await reader.all('notes', async ({ cursor, numItems }) => {
      const from = Number(cursor ?? 0)
      return { page: rows.slice(from, from + numItems), isDone: from + numItems >= rows.length, continueCursor: String(from + numItems) }
    })
    expect(kept).toEqual(rows.slice(0, kept.length))
    expect(kept.length).toBeGreaterThan(0)
    expect(reader.cut).toEqual([{ list: 'notes', kept: kept.length, leftOut: 450 - kept.length }])
  })

  test('counts at most three exports a day, and deletes each file when its link expires', async () => {
    const userId = 'u1'
    for (let made = 0; made < ACCOUNT_EXPORTS_PER_DAY; made++) {
      const { exportId } = await root.mutation(api.account.startExport, { userId })
      const stored = await root.action(api.account.storeExport, { exportId, data: `{"n":${made}}` })
      expect(stored?.url).toMatch(/^https:\/\//)
    }
    const refused = await root.mutation(api.account.startExport, { userId }).then(() => null, getBackendError)
    expect(refused).toMatchObject({ code: 'rate_limited', data: { limit: 'accountExport' } })
    // The deployment's clock runs a tick ahead of a frozen test clock per commit.
    expect(await root.query(api.account.exportStatus, { userId })).toMatchObject({ latest: { url: expect.any(String), expiresAt: expect.closeTo(Date.now() + ACCOUNT_EXPORT_LINK_MS, -2) }, remaining: 0 })
    /** The files in the component's storage, as text. */
    const files = () => root.run(async ctx => Promise.all((await ctx.db.system.query('_storage').collect()).map(async file => (await ctx.storage.get(file._id))?.text())))
    expect((await files()).sort()).toEqual(['{"n":0}', '{"n":1}', '{"n":2}'])
    vi.advanceTimersByTime(ACCOUNT_EXPORT_LINK_MS + 1)
    await root.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await root.query(api.account.exportStatus, { userId })).toEqual({ latest: null, remaining: 0 })
    expect(await files()).toEqual([])
  })

  test('schedules a deletion once, replaces its keep token, and cancels it by account or by token', async () => {
    const first = await root.mutation(api.account.requestDeletion, { userId: 'u1', graceMs: 1000, tokenHash: 'one' })
    expect(first).toEqual({ requestedAt: expect.any(Number), deletesAt: first.requestedAt + 1000, created: true })
    // Asking again keeps the date and replaces the token: the old link no longer works.
    vi.advanceTimersByTime(400)
    expect(await root.mutation(api.account.requestDeletion, { userId: 'u1', graceMs: 1000, tokenHash: 'two' })).toEqual({ ...first, created: false })
    expect(await root.query(api.account.deletion, { userId: 'u1' })).toEqual({ requestedAt: first.requestedAt, deletesAt: first.deletesAt })
    expect(await root.mutation(api.account.cancelDeletion, { tokenHash: 'one' })).toBeNull()
    expect(await root.mutation(api.account.cancelDeletion, { tokenHash: 'two' })).toEqual({ userId: 'u1' })
    expect(await root.query(api.account.deletion, { userId: 'u1' })).toBeNull()
    expect(await root.mutation(api.account.cancelDeletion, { userId: 'u1' })).toBeNull()
    await root.mutation(api.account.requestDeletion, { userId: 'u2', graceMs: 1000, tokenHash: 'three' })
    expect(await root.mutation(api.account.cancelDeletion, { userId: 'u2' })).toEqual({ userId: 'u2' })
  })

  test('erases an account only once its deletion is due, and never one that was cancelled', async () => {
    const seeded = await seed()
    await root.run(async (ctx) => {
      for (const row of await ctx.db.query('accountDeletions').collect()) await ctx.db.delete(row._id)
    })
    // Nothing scheduled: nothing to erase.
    expect(await root.mutation(api.account.forgetDue, { userId: seeded.gone })).toBeNull()
    await root.mutation(api.account.requestDeletion, { userId: seeded.gone, graceMs: 60_000, tokenHash: 'one' })
    expect(await root.mutation(api.account.forgetDue, { userId: seeded.gone })).toBeNull()
    expect((await everything()).user).toHaveLength(2)
    vi.advanceTimersByTime(60_001)
    const plan = await root.mutation(api.account.forgetDue, { userId: seeded.gone })
    expect(plan).toMatchObject({ email: GONE, left: [seeded.shared] })
    // Once the erasure started, the link no longer keeps the account.
    expect(await root.mutation(api.account.cancelDeletion, { tokenHash: 'one' })).toBeNull()
    await root.finishAllScheduledFunctions(() => vi.runAllTimers())
    const tables = await everything()
    expect(tables.user!.map(row => (row as { email: string }).email)).toEqual(['stays@example.com'])
    expect(tables.accountDeletions).toEqual([])
  })

  test('a due deletion waits while the account became the only owner of a workspace others belong to', async () => {
    const seeded = await seed()
    await root.run(async (ctx) => {
      for (const row of await ctx.db.query('accountDeletions').collect()) await ctx.db.delete(row._id)
    })
    await root.mutation(api.account.requestDeletion, { userId: seeded.gone, graceMs: 60_000, tokenHash: 'one' })
    // During the grace period, the account makes a workspace and brings someone in.
    const team = await root.run(async (ctx) => {
      const id = await ctx.db.insert('organization', { name: 'Team', slug: 'team', createdAt: 0 })
      await ctx.db.insert('member', { organizationId: id, userId: seeded.gone, role: 'owner', createdAt: 0 })
      await ctx.db.insert('member', { organizationId: id, userId: seeded.stays, role: 'member', createdAt: 0 })
      return id
    })
    vi.advanceTimersByTime(60_001)
    const answer = await root.mutation(api.account.forgetDue, { userId: seeded.gone })
    expect(answer).toEqual({ postponed: [team], deletesAt: Date.now() + 24 * 60 * 60 * 1000 })
    expect((await everything()).user).toHaveLength(2)
    expect(await root.query(api.account.deletion, { userId: seeded.gone })).toMatchObject({ deletesAt: Date.now() + 24 * 60 * 60 * 1000 })
    // Ownership moves: the next due call erases it.
    await root.run(async (ctx) => {
      const member = (await ctx.db.query('member').collect()).find(row => row.organizationId === team && row.userId === seeded.stays)!
      await ctx.db.patch(member._id, { role: 'owner' })
    })
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1)
    expect(await root.mutation(api.account.forgetDue, { userId: seeded.gone })).toMatchObject({ email: GONE })
  })

  test('bundles an export\'s files into zip parts that go with the export', async () => {
    const userId = 'u1'
    const { exportId } = await root.mutation(api.account.startExport, { userId })
    const stored = await root.run(async ctx => ({
      a: await ctx.storage.store(new Blob([new Uint8Array(10).fill(1)], { type: 'image/png' })),
      b: await ctx.storage.store(new Blob([new Uint8Array(10).fill(2)], { type: 'image/png' })),
      gone: await ctx.storage.store(new Blob(['x'])),
    }))
    await root.run(ctx => ctx.storage.delete(stored.gone))
    // A part never holds more than a part's memory: a file that would not fit starts the next.
    const split = await root.action(api.account.bundleFiles, { exportId, files: ['one', 'two', 'three'].map(name => ({ storageId: stored.a, name, size: 5 * 1024 * 1024 })) })
    expect(split.map(part => part.files)).toEqual([['one'], ['two'], ['three']])
    await root.run(async (ctx) => {
      for (const part of await ctx.db.query('accountExportParts').collect()) await ctx.db.delete('accountExportParts', part._id)
    })
    const parts = await root.action(api.account.bundleFiles, { exportId, files: [
      { storageId: stored.a, name: 'files/a.png', size: 10 },
      { storageId: stored.b, name: 'files/b.png', size: 10 },
      // Gone, and too big to bundle: left out of every part.
      { storageId: stored.gone, name: 'files/gone.png', size: 10 },
      { storageId: stored.a, name: 'files/big.png', size: 64 * 1024 * 1024 },
    ] })
    expect(parts).toEqual([{ url: expect.stringMatching(/^https:\/\//), bytes: expect.any(Number), files: ['files/a.png', 'files/b.png'] }])
    const bytes = await root.run(async (ctx) => {
      const [part] = await ctx.db.query('accountExportParts').collect()
      return Array.from(new Uint8Array(await (await ctx.storage.get(part!.storageId))!.arrayBuffer()))
    })
    const unzipped = unzipSync(new Uint8Array(bytes))
    expect(Object.keys(unzipped).sort()).toEqual(['files/a.png', 'files/b.png'])
    expect(unzipped['files/a.png']).toEqual(new Uint8Array(10).fill(1))
    await root.action(api.account.storeExport, { exportId, data: '{}' })
    expect((await root.query(api.account.exportStatus, { userId })).latest?.parts).toEqual([{ url: parts[0]!.url, bytes: parts[0]!.bytes, files: 2 }])
    // The sweep of unclaimed uploads keeps a part while its export lives; the link ends with the export's.
    vi.advanceTimersByTime(ACCOUNT_EXPORT_LINK_MS + 1)
    await root.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await root.run(ctx => ctx.db.query('accountExportParts').collect())).toEqual([])
    expect(await root.query(api.account.exportStatus, { userId })).toMatchObject({ latest: null })
  })

  test('lists the workspaces an account is the only owner of while others belong to them', async () => {
    const seeded = await seed()
    // Acme has another owner: the account may go.
    expect(await root.query(api.account.soleOwnerships, { userId: seeded.gone })).toEqual([])
    await root.run(async (ctx) => {
      const team = await ctx.db.insert('organization', { name: 'Team', slug: 'team', createdAt: 0 })
      await ctx.db.insert('member', { organizationId: team, userId: seeded.gone, role: 'owner', createdAt: 0 })
      await ctx.db.insert('member', { organizationId: team, userId: seeded.stays, role: 'member', createdAt: 0 })
    })
    expect(await root.query(api.account.soleOwnerships, { userId: seeded.gone })).toHaveLength(1)
  })
})

describe('the app\'s half', () => {
  const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
  const audit = setupAudit(components as never)
  const billing = { forgetAccount: vi.fn(async (_ctx: { runQuery: (ref: never, args: never) => Promise<unknown> }, _erasure: unknown) => {}), exportAccount: vi.fn(async (_ctx: unknown, account: { userId: string }) => [{ entityId: account.userId, subscriptions: [], orders: [] }]) }
  const email = { forgetContact: vi.fn(async (_email: string) => {}), forgetSequences: vi.fn(async (_ctx: unknown, _person: unknown) => {}), sendTemplate: vi.fn(async (_ctx: unknown, _name: string, _data: unknown, _options?: unknown) => null as string | null) }
  const notesFor = vi.fn((_userId: string) => [{ text: 'a note' }])
  const onUserDeleted = vi.fn(async (_ctx: unknown, _user: unknown) => {})
  const leaveRooms = vi.fn(async (_ctx: unknown, _erased: unknown) => {})
  const account = setupAccount(components as never, {
    grace: 7 * 24 * 60 * 60 * 1000,
    audit,
    billing,
    email,
    leaveRooms,
    onUserDeleted,
    sources: {
      notes: {
        description: 'The notes the account wrote.',
        export: makeFunctionReference<'query'>('account:exportNotes') as never,
        forget: makeFunctionReference<'mutation'>('account:forgetNotes') as never,
      },
    },
  })
  const appSchema = defineSchema({ notes: defineTable({ userId: v.string(), text: v.string() }).index('userId', ['userId']) })
  const exportNotes = queryGeneric({ args: { userId: v.string() }, handler: async (_ctx, { userId }) => notesFor(userId) })
  // Two notes a batch, so the erasure runs it again until it is done.
  const forgetNotes = mutationGeneric({
    args: { userId: v.optional(v.string()), email: v.optional(v.string()) },
    handler: async (ctx, { userId }) => {
      if (!userId) return { done: true }
      const rows = await ctx.db.query('notes').withIndex('userId', q => q.eq('userId', userId)).take(2)
      for (const row of rows) await ctx.db.delete(row._id)
      return { done: rows.length < 2 }
    },
  })
  const forget = mutationGeneric({ args: { userId: v.optional(v.string()), email: v.optional(v.string()), workspaceId: v.optional(v.string()) }, handler: async (ctx, target) => account.forget(ctx as never, target) })
  const forgetEmail = mutationGeneric({ args: { email: v.string() }, handler: async (ctx, { email }) => account.forgetEmail(ctx as never, email) })
  const schedule = mutationGeneric({ args: { userId: v.string() }, handler: async (ctx, { userId }) => account.scheduleDeletion(ctx as never, userId) })
  const testApp = backendTest(appSchema, {
    './_generated/api.js': () => Promise.resolve({}),
    './account.js': () => Promise.resolve({ ...account.api, exportNotes, forgetNotes, forget, forgetEmail, schedule }),
  })
  const exportRef = makeFunctionReference<'action'>('account:exportAccountData')
  const latestRef = makeFunctionReference<'query'>('account:getAccountExport')
  const deletionRef = makeFunctionReference<'query'>('account:getAccountDeletion')
  const keepRef = makeFunctionReference<'mutation'>('account:cancelAccountDeletion')
  const scheduleRef = makeFunctionReference<'mutation'>('account:schedule')
  // A week: a timer past 2^31 ms fires at once in a test.
  const GRACE_MS = 7 * 24 * 60 * 60 * 1000
  /** The token in the keep link of the latest "scheduled" email. */
  const lastKeepToken = () => {
    const calls = email.sendTemplate.mock.calls.filter(([, name]) => name === 'deletionScheduled')
    return new URL((calls.at(-1)![2] as { keepUrl: string }).keepUrl).searchParams.get('token')!
  }
  let t: ReturnType<typeof testApp>

  beforeAll(() => {
    vi.stubEnv('SITE_URL', 'http://localhost:3000')
  })

  afterAll(() => {
    vi.unstubAllEnvs()
  })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    t = testApp()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    billing.forgetAccount.mockReset().mockResolvedValue(undefined)
    email.forgetContact.mockReset().mockResolvedValue(undefined)
    email.sendTemplate.mockReset().mockResolvedValue(null)
    onUserDeleted.mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const activity = () => t.query(components.backend.audit.list, { view: { kind: 'all', viewerId: 'reader' }, paginationOpts: { numItems: 50, cursor: null } })

  test('exports the account\'s data, its billing records and the app\'s own, behind a link that expires within the hour', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const made = await ada.action(exportRef, {}) as { url: string, createdAt: number, expiresAt: number }
    // The deployment's clock runs a tick ahead of a frozen test clock per commit.
    expect(made).toEqual({ url: expect.stringMatching(/^https:\/\//), createdAt: expect.closeTo(Date.now(), -2), expiresAt: made.createdAt + ACCOUNT_EXPORT_LINK_MS, parts: [] })
    expect(await ada.query(latestRef, {})).toEqual({ latest: made, remaining: ACCOUNT_EXPORTS_PER_DAY - 1 })
    expect(notesFor).toHaveBeenCalledWith(ada.userId)
    expect(billing.exportAccount).toHaveBeenCalledWith(expect.anything(), { userId: ada.userId, deleted: [ada.workspaceId] })
    expect((await activity()).page).toEqual([expect.objectContaining({ type: 'account.data_exported', actor: expect.objectContaining({ id: ada.userId }) })])
    vi.advanceTimersByTime(ACCOUNT_EXPORT_LINK_MS + 1)
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await ada.query(latestRef, {})).toEqual({ latest: null, remaining: ACCOUNT_EXPORTS_PER_DAY - 1 })
  })

  test('bundles the account\'s files into zip parts, listed beside its export', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    for (const byte of [1, 2]) {
      await t.mutation(components.backend.storage.store, { bytes: new Uint8Array(20).fill(byte).buffer, contentType: 'image/png', owner: { userId: ada.userId }, holder: ada.userId, limits: {} })
    }
    const made = await ada.action(exportRef, {}) as { parts: Array<{ url: string, bytes: number, files: number }> }
    expect(made.parts).toEqual([{ url: expect.stringMatching(/^https:\/\//), bytes: expect.any(Number), files: 2 }])
    expect(await ada.query(latestRef, {})).toMatchObject({ latest: { parts: made.parts } })
    vi.advanceTimersByTime(ACCOUNT_EXPORT_LINK_MS + 1)
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await ada.query(latestRef, {})).toMatchObject({ latest: null })
  })

  test('tells the app\'s user:deleted hook once, whoever deletes the account, and again when it throws', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.mutation(scheduleRef, { userId: ada.userId })
    expect(onUserDeleted).not.toHaveBeenCalled()
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(onUserDeleted).toHaveBeenCalledExactlyOnceWith(expect.anything(), { id: ada.userId, email: 'ada@example.com', name: expect.any(String) })
    // Out of the presence rooms first, its own workspace's with it.
    expect(leaveRooms).toHaveBeenCalledExactlyOnceWith(expect.anything(), { userId: ada.userId, deleted: [ada.workspaceId] })
    // Server code, or an administrator: the hook that throws runs again, and holds back nothing else.
    const bob = await asUser(t, { email: 'bob@example.com' })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    onUserDeleted.mockReset().mockRejectedValueOnce(new Error('a team channel that is down')).mockResolvedValue(undefined)
    email.forgetContact.mockClear()
    email.forgetSequences.mockClear()
    await t.mutation(makeFunctionReference<'mutation'>('account:forget'), { userId: bob.userId })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(onUserDeleted).toHaveBeenCalledTimes(2)
    expect(onUserDeleted).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ id: bob.userId, email: 'bob@example.com' }))
    expect(email.forgetContact).toHaveBeenCalledExactlyOnceWith('bob@example.com')
    expect(email.forgetSequences).toHaveBeenCalledExactlyOnceWith(expect.anything(), { userId: bob.userId, email: 'bob@example.com' })
    // A later round, hours on, still knows whose account it was.
    const eva = await asUser(t, { email: 'eva@example.com' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    onUserDeleted.mockReset().mockRejectedValue(new Error('a team channel that is down'))
    await t.mutation(makeFunctionReference<'mutation'>('account:forget'), { userId: eva.userId })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(onUserDeleted).toHaveBeenCalledTimes(ERASURE_ATTEMPTS * (1 + LATE_ROUNDS))
    const [first, ...later] = onUserDeleted.mock.calls.map(([, user]) => user as { name: string })
    expect(first!.name).not.toBe('')
    expect(new Set(later.map(user => user.name))).toEqual(new Set([first!.name]))
    // An address without an account, and a workspace, are nobody's account.
    onUserDeleted.mockReset().mockResolvedValue(undefined)
    await t.mutation(makeFunctionReference<'mutation'>('account:forgetEmail'), { email: 'eve@example.com' })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(onUserDeleted).not.toHaveBeenCalled()
  })

  test('schedules a deletion, emails the keep link, and erases the account when the grace period ends', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const deletion = await t.mutation(scheduleRef, { userId: ada.userId }) as { requestedAt: number, deletesAt: number }
    expect(deletion.deletesAt).toBe(deletion.requestedAt + GRACE_MS)
    expect(await ada.query(deletionRef, {})).toEqual(deletion)
    // The account works as before, and its address is told when and how to keep it.
    expect(email.sendTemplate).toHaveBeenCalledWith(expect.anything(), 'deletionScheduled', { email: 'ada@example.com', deletesAt: deletion.deletesAt, keepUrl: expect.stringMatching(/^http:\/\/localhost:3000\/account\/keep\?token=[\w-]{43}$/) }, expect.objectContaining({ idempotencyKey: expect.any(String) }))
    expect((await activity()).page).toEqual([expect.objectContaining({ type: 'account.deletion_scheduled', actor: expect.objectContaining({ id: ada.userId }) })])
    // Asking again keeps the date, sends a new link and schedules nothing more.
    expect(await t.mutation(scheduleRef, { userId: ada.userId })).toEqual(deletion)
    expect(email.sendTemplate).toHaveBeenCalledTimes(2)
    expect(billing.forgetAccount).not.toHaveBeenCalled()
    vi.advanceTimersByTime(GRACE_MS + 1)
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(billing.forgetAccount).toHaveBeenCalledTimes(1)
    expect(email.forgetContact).toHaveBeenCalledWith('ada@example.com')
    expect(await t.query(components.backend.adapter.findOne, { model: 'user', where: [{ field: '_id', value: ada.userId }] } as never)).toBeNull()
    expect(await t.query(components.backend.account.deletion, { userId: ada.userId })).toBeNull()
  })

  test('schedules from a test\'s own context, as the docs\' example does', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.run(ctx => account.scheduleDeletion(ctx as never, ada.userId))
    expect((await ada.query(deletionRef, {}))?.deletesAt).toBeGreaterThan(Date.now())
    expect(await ada.mutation(keepRef, {})).toBe(true)
  })

  test('keeps the account with the emailed link, without signing in, once, and a newer link replaces the older', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.mutation(scheduleRef, { userId: ada.userId })
    const older = lastKeepToken()
    await t.mutation(scheduleRef, { userId: ada.userId })
    const newer = lastKeepToken()
    expect(newer).not.toBe(older)
    expect(await t.mutation(keepRef, { token: older })).toBe(false)
    expect(await t.mutation(keepRef, { token: 'not-a-token' })).toBe(false)
    expect(await t.mutation(keepRef, { token: newer })).toBe(true)
    expect(await t.mutation(keepRef, { token: newer })).toBe(false)
    expect(email.sendTemplate).toHaveBeenLastCalledWith(expect.anything(), 'deletionCanceled', { email: 'ada@example.com' }, expect.anything())
    expect(await ada.query(deletionRef, {})).toBeNull()
    expect((await activity()).page.map(event => event.type)).toEqual(expect.arrayContaining(['account.deletion_canceled']))
    // The timer fires at the end of the grace period and finds nothing to erase.
    vi.advanceTimersByTime(GRACE_MS + 1)
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(billing.forgetAccount).not.toHaveBeenCalled()
    expect(await t.query(components.backend.adapter.findOne, { model: 'user', where: [{ field: '_id', value: ada.userId }] } as never)).not.toBeNull()
  })

  test('lets the signed-in account keep itself, and refuses an administrator acting as it', async () => {
    const admin = await asUser(t, { role: 'admin', workspace: false })
    const ada = await asUser(t, { email: 'ada@example.com' })
    const visited = await asUser(t, { impersonatedBy: admin.userId })
    await t.mutation(scheduleRef, { userId: ada.userId })
    expect(await t.mutation(keepRef, {}).then(() => null, getBackendError)).toMatchObject({ code: 'unauthenticated' })
    expect(await visited.mutation(keepRef, {}).then(() => null, getBackendError)).toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
    expect(await visited.query(deletionRef, {})).toBeNull()
    expect(await ada.mutation(keepRef, {})).toBe(true)
    expect(await ada.mutation(keepRef, {})).toBe(false)
    expect(await ada.query(deletionRef, {})).toBeNull()
  })

  test('still schedules the deletion when the email cannot be sent, and logs it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    email.sendTemplate.mockRejectedValue(new Error('provider down'))
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.mutation(scheduleRef, { userId: ada.userId })
    expect(await ada.query(deletionRef, {})).toMatchObject({ deletesAt: expect.any(Number) })
    expect(warn.mock.calls.some(([line]) => String(line).includes('account.deletion_email_unsent'))).toBe(true)
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ada@example.com')
  })

  test('refuses an export to an administrator acting as the account, and past three a day', async () => {
    const admin = await asUser(t, { role: 'admin', workspace: false })
    const visited = await asUser(t, { impersonatedBy: admin.userId })
    expect(await visited.action(exportRef, {}).then(() => null, getBackendError)).toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
    expect(await visited.query(latestRef, {})).toBeNull()
    expect(await t.action(exportRef, {}).then(() => null, getBackendError)).toMatchObject({ code: 'unauthenticated' })
    const ada = await asUser(t)
    for (let made = 0; made < ACCOUNT_EXPORTS_PER_DAY; made++) await ada.action(exportRef, {})
    expect(await ada.action(exportRef, {}).then(() => null, getBackendError)).toMatchObject({ code: 'rate_limited', data: { limit: 'accountExport' } })
  })

  test('runs the providers\' and the app\'s part of an erasure by name, each source until it is done', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const acme = await seedWorkspace(t, { name: 'Acme' })
    await asUser(t, { workspace: acme, workspaceRole: 'owner' })
    await t.run(async (ctx) => {
      for (let index = 0; index < 5; index++) await ctx.db.insert('notes', { userId: ada.userId, text: `note ${index}` })
    })
    await t.run(ctx => ctx.db.insert('notes', { userId: 'someone else', text: 'kept' }))
    // Ada joins Acme as a member, so it is a workspace she leaves.
    await t.mutation(components.backend.adapter.create, { input: { model: 'member', data: { organizationId: acme, userId: ada.userId, role: 'member', createdAt: Date.now() } } } as never)
    const plan = await t.mutation(makeFunctionReference<'mutation'>('account:forget'), { userId: ada.userId })
    expect(plan).toEqual({ deleted: [ada.workspaceId], left: [acme], email: 'ada@example.com' })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(billing.forgetAccount).toHaveBeenCalledWith(expect.anything(), { userId: ada.userId, deleted: [ada.workspaceId], left: [acme] })
    expect(email.forgetContact).toHaveBeenCalledWith('ada@example.com')
    expect(await t.run(ctx => ctx.db.query('notes').collect())).toEqual([expect.objectContaining({ userId: 'someone else' })])
    expect(await t.query(components.backend.adapter.findOne, { model: 'user', where: [{ field: '_id', value: ada.userId }] } as never)).toBeNull()
  })

  test('retries a provider that fails, each wait twice the last, then gives up, logs it and records it for administrators', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    email.forgetContact.mockRejectedValue(new Error('provider down'))
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.mutation(makeFunctionReference<'mutation'>('account:forget'), { userId: ada.userId })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    // Its quick retries, then each of the late rounds hours apart, and each round's own quick retries.
    expect(email.forgetContact).toHaveBeenCalledTimes(ERASURE_ATTEMPTS * (1 + LATE_ROUNDS))
    // The billing customer, done in the first run, ran once.
    expect(billing.forgetAccount).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls.filter(([line]) => String(line).includes('account.erasure_retried'))).toHaveLength((ERASURE_ATTEMPTS - 1) * (1 + LATE_ROUNDS))
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/^\[nuxt-backend\] account\.erasure_failed: .*emailContact/))
    expect(JSON.stringify(error.mock.calls)).not.toContain('ada@example.com')
    expect((await activity()).page).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'account.erasure_failed', actor: expect.objectContaining({ kind: 'app' }), subject: null, data: { source: 'emailContact', attempts: ERASURE_ATTEMPTS } })]))
  })

  test('gives each participant its own tries, whichever failed before it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    billing.forgetAccount.mockRejectedValue(new Error('provider 503'))
    email.forgetContact.mockRejectedValue(new Error('provider down'))
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.mutation(makeFunctionReference<'mutation'>('account:forget'), { userId: ada.userId })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(billing.forgetAccount).toHaveBeenCalledTimes(ERASURE_ATTEMPTS * (1 + LATE_ROUNDS))
    expect(email.forgetContact).toHaveBeenCalledTimes(ERASURE_ATTEMPTS * (1 + LATE_ROUNDS))
  })

  test('leaves an account\'s kept plan alone when its old address is erased', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    billing.forgetAccount.mockRejectedValue(new Error('provider 503'))
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.mutation(makeFunctionReference<'mutation'>('account:forget'), { userId: ada.userId })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    email.forgetContact.mockClear()
    await t.mutation(makeFunctionReference<'mutation'>('account:forgetEmail'), { email: 'ada@example.com' })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    // The address's own erasure ran whole, and the account's plan still names what is left of it.
    expect(email.forgetContact).toHaveBeenCalledExactlyOnceWith('ada@example.com')
    expect(await t.query(components.backend.erasures.failure, { userId: ada.userId })).toMatchObject({ userId: ada.userId, failed: ['billingCustomer'] })
  })

  test('keeps the plan of a provider part that gave up, and erases what it named on a retry, the workspaces long gone', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    billing.forgetAccount.mockRejectedValue(new Error('provider 503'))
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.mutation(makeFunctionReference<'mutation'>('account:forget'), { userId: ada.userId })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    // The component's part finished, the workspace with it; the billing customer's plan is kept.
    expect(await t.query(components.backend.erasures.failure, { userId: ada.userId })).toMatchObject({ deleted: [ada.workspaceId], failed: ['billingCustomer'], done: expect.arrayContaining(['emailContact']), rounds: LATE_ROUNDS + 1 })
    for (const [, erasure] of billing.forgetAccount.mock.calls) expect(erasure).toEqual({ userId: ada.userId, deleted: [ada.workspaceId], left: [] })
    // Once the cause is fixed, a retry erases the customer the plan named, and forgets the plan.
    billing.forgetAccount.mockReset().mockResolvedValue(undefined)
    email.forgetContact.mockClear()
    await t.action(makeFunctionReference<'action', { retryFailed: boolean }>('account:runErasure') as unknown as FunctionReference<'action', 'internal', { retryFailed: boolean }>, { retryFailed: true })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(billing.forgetAccount).toHaveBeenCalledExactlyOnceWith(expect.anything(), { userId: ada.userId, deleted: [ada.workspaceId], left: [] })
    expect(email.forgetContact).not.toHaveBeenCalled()
    expect(await t.query(components.backend.erasures.failures, {})).toEqual([])
  })

  test('erases a deleted workspace as an account\'s: its provider customer, retried from the kept plan, and none of a person\'s sources', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    billing.forgetAccount.mockRejectedValue(new Error('provider 503'))
    const acme = await seedWorkspace(t, { name: 'Acme' })
    const grace = await asUser(t, { email: 'grace@example.com', workspace: acme, workspaceRole: 'owner' })
    await t.run(ctx => ctx.db.insert('notes', { userId: grace.userId, text: 'mine' }))
    expect(await t.mutation(makeFunctionReference<'mutation'>('account:forget'), { workspaceId: acme })).toEqual({ deleted: [acme], left: [] })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(billing.forgetAccount).toHaveBeenCalledTimes(ERASURE_ATTEMPTS * (1 + LATE_ROUNDS))
    expect(await t.query(components.backend.erasures.failure, { workspaceId: acme })).toMatchObject({ workspaceId: acme, deleted: [acme], failed: ['billingCustomer'] })
    billing.forgetAccount.mockReset().mockResolvedValue(undefined)
    await t.action(makeFunctionReference<'action', { retryFailed: boolean }>('account:runErasure') as unknown as FunctionReference<'action', 'internal', { retryFailed: boolean }>, { retryFailed: true })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(billing.forgetAccount).toHaveBeenCalledExactlyOnceWith(expect.anything(), { deleted: [acme], left: [] })
    expect(await t.query(components.backend.erasures.failures, {})).toEqual([])
    expect(email.forgetContact).not.toHaveBeenCalled()
    expect(await t.run(ctx => ctx.db.query('notes').collect())).toHaveLength(1)
    expect(await t.query(components.backend.adapter.findOne, { model: 'organization', where: [{ field: '_id', value: acme }] } as never)).toBeNull()
  })

  // The component's part finished in seconds, and took the customer id a retry finds the provider's customer by.
  test('keeps the record of a provider customer until the provider part that failed got to it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ada = await asUser(t, { email: 'ada@example.com' })
    await seedRecordCustomer(t, ada.workspaceId!, 'cus_ada')
    const found: unknown[] = []
    billing.forgetAccount.mockImplementation(async (ctx) => {
      found.push(await ctx.runQuery(components.backend.records.customerOf as never, { entityId: ada.workspaceId!, provider: 'polar' } as never))
      if (found.length < 3) throw new Error('provider 503')
    })
    await t.mutation(makeFunctionReference<'mutation'>('account:forget'), { userId: ada.userId })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(found).toEqual(['cus_ada', 'cus_ada', 'cus_ada'])
  })

  test('runs a kept plan again when the account\'s erasure is run again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    billing.forgetAccount.mockRejectedValue(new Error('missing scope'))
    const ada = await asUser(t, { email: 'ada@example.com' })
    const forgetRef = makeFunctionReference<'mutation'>('account:forget')
    await t.mutation(forgetRef, { userId: ada.userId })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    billing.forgetAccount.mockReset().mockResolvedValue(undefined)
    // The component works out nothing left to delete; the kept plan still names the workspace.
    expect(await t.mutation(forgetRef, { userId: ada.userId })).toMatchObject({ deleted: [] })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(billing.forgetAccount).toHaveBeenCalledExactlyOnceWith(expect.anything(), { userId: ada.userId, deleted: [ada.workspaceId], left: [] })
    expect(await t.query(components.backend.erasures.failure, { userId: ada.userId })).toBeNull()
  })

  describe('the overdue erasures, which `doctor --fix` starts', () => {
    const DAY_MS = 24 * 60 * 60 * 1000
    const eraseOverdue = () => t.action(makeFunctionReference<'action', { overdue: boolean }>('account:runErasure') as unknown as FunctionReference<'action', 'internal', { overdue: boolean }>, { overdue: true })
    /** A deletion whose call was lost: the row, and no call on the scheduler. */
    const lostDeletion = (userId: string, graceMs: number) => t.mutation(components.backend.account.requestDeletion, { userId, graceMs, tokenHash: `keep-${userId}` })
    const exists = async (userId: string) => await t.query(components.backend.adapter.findOne, { model: 'user', where: [{ field: '_id', value: userId }] } as never) !== null
    const overdue = () => t.query(components.backend.erasures.overdueDeletions, {})

    test('erases an account a day past its date, and none that is due later, cancelled or erased', async () => {
      const [late, justDue, later, kept, erased] = [await asUser(t), await asUser(t), await asUser(t), await asUser(t), await asUser(t)]
      await lostDeletion(late.userId, -3 * DAY_MS)
      // Its call may still be on its way: Convex runs late under load.
      await lostDeletion(justDue.userId, -DAY_MS / 2)
      await lostDeletion(later.userId, 5 * DAY_MS)
      await lostDeletion(kept.userId, -3 * DAY_MS)
      await t.mutation(components.backend.account.cancelDeletion, { userId: kept.userId })
      await lostDeletion(erased.userId, -3 * DAY_MS)
      await t.mutation(makeFunctionReference<'mutation'>('account:forget'), { userId: erased.userId })
      await t.finishAllScheduledFunctions(() => vi.runAllTimers())
      billing.forgetAccount.mockClear()

      expect(await overdue()).toEqual([late.userId])
      await eraseOverdue()
      await t.finishAllScheduledFunctions(() => vi.runAllTimers())
      expect(await Promise.all([late, justDue, later, kept, erased].map(({ userId }) => exists(userId)))).toEqual([false, true, true, true, false])
      expect(billing.forgetAccount).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ userId: late.userId }))
      expect(await overdue()).toEqual([])
    })

    test('spares an account whose person keeps it before the call runs', async () => {
      const ada = await asUser(t)
      await lostDeletion(ada.userId, -3 * DAY_MS)
      await eraseOverdue()
      expect(await ada.mutation(keepRef, {})).toBe(true)
      await t.finishAllScheduledFunctions(() => vi.runAllTimers())
      expect(await exists(ada.userId)).toBe(true)
      expect(billing.forgetAccount).not.toHaveBeenCalled()
    })

    test('starts them a second apart, longest overdue first', async () => {
      for (let index = 0; index < 105; index++) await lostDeletion(`gone-${index}`, -(2 + index) * DAY_MS)
      await eraseOverdue()
      const calls = await t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.state.kind === 'pending').map(job => ({ due: (job.args[0] as { due?: string }).due, at: job.scheduledTime })))
      expect(calls).toHaveLength(105)
      expect(calls[0]!.due).toBe('gone-104')
      expect(calls.at(-1)!.at - calls[0]!.at).toBe(104 * 1000)
    })
  })

  test('erases someone without an account by address, and refuses an address an account holds', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    expect(await t.mutation(makeFunctionReference<'mutation'>('account:forgetEmail'), { email: 'ADA@example.com' }).then(() => null, getBackendError))
      .toMatchObject({ code: 'invalid_input', data: { field: 'email', reason: 'has_account' } })
    await t.mutation(makeFunctionReference<'mutation'>('account:forgetEmail'), { email: 'Grace@example.com' })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(email.forgetContact).toHaveBeenCalledWith('grace@example.com')
    expect(billing.forgetAccount).not.toHaveBeenCalled()
    expect(await t.query(components.backend.adapter.findOne, { model: 'user', where: [{ field: '_id', value: ada.userId }] } as never)).not.toBeNull()
  })
})
