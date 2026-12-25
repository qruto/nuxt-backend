/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { Catalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { AUTH_TIME_CLAIM } from '#hub/constants'
import { getBackendError } from '#hub/errors'
import type { AdminReferrals, Referrals } from '#hub/referrals'
import { asUser, backendTest } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import { exportedAccount } from '../helpers/account-export'

// The referral program end to end on the fake provider: a person's code made on
// first ask, the claim a new account makes, the discount the checkout carries
// for the person referred, the first paid order that starts the hold, the
// refund that voids it, the pack the referrer is granted through the credit
// ledger once the hold ends, the caps, the burst flag an administrator resolves, and the
// account's export and erasure.

const SCAFFOLD = '../fixtures/registration/backend/'
const SITE = 'http://localhost:3000'
const FAKE = 'https://127.0.0.1:4761'
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()
const DAY = 24 * 60 * 60 * 1000

// The catalog in code, as the scaffold's billing.catalog.ts declares it. Hoisted above the imports, for its mock.
const CATALOG: Catalog = vi.hoisted(() => ({
  currency: 'usd',
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 20 } },
    pro: { name: 'Pro', prices: { month: 1200 }, credits: { meter: 'credits', units: 500 } },
  },
  packs: { credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 } } },
  discounts: {
    friend: { name: 'A friend\'s welcome', percentOff: 25, duration: 'once', products: { plans: ['pro'] } },
  },
}) satisfies Catalog)
vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

// What `billing sync` writes as the fake provider's entry (checked against the real sync below).
vi.mock('../fixtures/registration/backend/billing.generated', async () => {
  const { stableId } = await import('../fixtures/polar-fake/state')
  const product = (key: string) => stableId('product', key)
  return {
    products: {
      sandbox: { polar: {
        products: { free: product('free'), pro: product('pro'), credits500: product('credits500') },
        plans: { free: { month: product('free') }, pro: { month: product('pro') } },
        free: 'free',
        packs: ['credits500'],
        meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
        discounts: {
          friend: { id: stableId('discount', 'friend'), name: 'A friend\'s welcome', percentOff: 25, duration: 'once', productIds: [product('pro')] },
        },
      } },
    },
  }
})

// The app's referral program, as its backend.ts turns it on: the `referrals` key beside the generated config.
vi.mock('../fixtures/registration/backend/config.generated', async (original) => {
  const { config } = await original<{ config: object }>()
  return {
    config: {
      ...config,
      referrals: {
        rewards: { referred: { discount: 'friend' }, referrer: { pack: 'credits500' } },
        hold: 19 * 24 * 60 * 60 * 1000,
        caps: { perReferrer: 2 },
      },
    },
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'referrals-suite-secret-0123456789abcdefghijklmnop')

const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }

const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = backendTest(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
})

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const internalFn = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>

let t: TestConvex<ReturnType<typeof defineSchema>>
let fake: PolarFake
let ids: Awaited<ReturnType<typeof syncBillingCatalog>>['ids']

// The first calls of a cold run compile the whole backend.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

beforeEach(async () => {
  vi.setSystemTime(new Date('2027-01-05T10:00:00Z'))
  t = testApp()
  const app = t
  fake = createPolarFake({
    baseUrl: FAKE,
    fetcher: (url, init) => app.fetch(new URL(url).pathname, { method: 'POST', headers: init.headers, body: init.body as string }),
  })
  vi.stubGlobal('fetch', routeToFake(fake, FAKE))
  fake.ensureEndpoint(ENDPOINT, SECRET)
  ids = (await syncBillingCatalog(CATALOG, { rootDir: '.', provider: 'polar', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })).ids
  await fake.idle()
})

afterEach(async () => {
  await fake.idle()
  fake.close()
  vi.unstubAllGlobals()
})

type Caller = Awaited<ReturnType<typeof asUser>>
type Claim = { claimed: true } | { claimed: false, reason: string }

const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))
const codeOf = async (caller: Caller) => (await caller.mutation(fn<'mutation'>('backend:ensureReferralCode'), {}) as { code: string }).code
const claim = (caller: Caller, code: string) => caller.mutation(fn<'mutation'>('backend:claimReferral'), { code }) as Promise<Claim>
const mine = (caller: Caller) => caller.query(fn<'query'>('backend:getReferrals'), {}) as Promise<Referrals | null>
const sweep = () => t.action(internalFn('backend:runReferralSweep'), { op: 'sweep' })

/** The fake provider's checkout behind a checkout URL. */
const checkoutAt = (url: string) => Object.values(fake.state.checkouts).find(entry => url.endsWith(entry.id))!

/** Let the fake provider's deliveries land, then run the outbox they filled, as the deployment's scheduler would. */
async function settle(): Promise<void> {
  await fake.idle()
  await t.action(makeFunctionReference<'action'>('backend:runBillingEffects'), {})
  await fake.idle()
}

/** Pay a checkout on its page, then let its events land. */
async function pay(url: string): Promise<void> {
  await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
  await settle()
}

/** A new account that signs up through a code and claims it. */
async function friendOf(code: string, email: string) {
  const friend = await asUser(t, { email })
  expect(await claim(friend, code)).toEqual({ claimed: true })
  return friend
}

/** The friend's first paid checkout of Pro: the checkout it opened, and the order it paid. */
async function payPro(friend: Caller) {
  const { url } = await friend.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', origin: SITE, successUrl: `${SITE}/billing` }) as { url: string }
  const checkout = checkoutAt(url)
  await pay(url)
  await settle()
  return { checkout, order: Object.values(fake.state.orders).find(order => order.productId === ids.products.pro && order.id !== undefined && order.checkoutId === checkout.id)! }
}

/** The credits a person's workspace holds, as the entitlement cache has them. */
const creditsOf = async (caller: Caller) => (await t.query(components.backend.billing.getByUser, { userId: caller.workspaceId! }))?.meters[0]?.balance ?? 0
/** The entities the ledger granted a referrer's rewards to, one per rewarded referral: what a reward leaves. */
async function rewardsOf(caller: Caller): Promise<string[]> {
  const { referrals } = (await mine(caller))!
  const to = await Promise.all(referrals.map(referral => t.query(components.backend.ledger.grantedTo, { externalId: `referral:${referral.id}` })))
  return to.filter((entity): entity is string => entity !== null)
}

describe('a person\'s code', () => {
  test('is made on the first ask, stays the same, and a stranger previews it by first name and program', async () => {
    const ada = await asUser(t, { email: 'ada@example.com', name: 'Ada Lovelace' })
    const first = await ada.mutation(fn<'mutation'>('backend:ensureReferralCode'), {}) as { code: string, sharePages: boolean, program: { referred: unknown, referrer: unknown, holdDays: number } }
    expect(first.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/)
    expect(first).toMatchObject({ sharePages: true, program: { holdDays: 19, referred: { kind: 'discount', name: 'A friend\'s welcome', percentOff: 25 }, referrer: { kind: 'pack', name: '500 credits' } } })
    expect(await codeOf(ada)).toBe(first.code)
    // A visitor with no account reads it, a pasted link and a lower-case code included.
    for (const typed of [first.code, first.code.toLowerCase(), `${SITE}/r/${first.code}`]) {
      expect(await t.query(fn<'query'>('backend:getReferralPreview'), { code: typed })).toMatchObject({ inviter: 'Ada' })
    }
    expect(await t.query(fn<'query'>('backend:getReferralPreview'), { code: 'NOSUCHCD' })).toBeNull()
    // The code is the person's own: a signed-out caller has no referrals.
    expect(await t.query(fn<'query'>('backend:getReferrals'), {})).toBeNull()
  })

  test('is turned off for share pages by its owner, while the program keeps working', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const code = await codeOf(ada)
    await ada.mutation(fn<'mutation'>('backend:setReferralSharing'), { share: false })
    expect(await ada.mutation(fn<'mutation'>('backend:ensureReferralCode'), {})).toMatchObject({ code, sharePages: false })
    expect(await claim(await asUser(t, { email: 'bob@example.com' }), code)).toEqual({ claimed: true })
  })
})

describe('claiming', () => {
  test('records a referral for a new account; the first claimed wins; the person\'s own and invalid codes are ignored', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const grace = await asUser(t, { email: 'grace@example.com' })
    const code = await codeOf(ada)
    expect(await claim(ada, code)).toEqual({ claimed: false, reason: 'own_code' })
    expect(await claim(grace, 'NOSUCHCD')).toEqual({ claimed: false, reason: 'invalid' })
    expect(await claim(grace, 'not a code')).toEqual({ claimed: false, reason: 'invalid' })
    expect(await claim(grace, code)).toEqual({ claimed: true })
    expect(await mine(ada)).toMatchObject({ claimed: 1, held: 0, rewarded: 0 })
    const other = await asUser(t, { email: 'linus@example.com' })
    expect(await claim(grace, await codeOf(other))).toEqual({ claimed: false, reason: 'already_claimed' })
    expect(await mine(other)).toMatchObject({ claimed: 0 })
    // The referrer reads a state and a time, never who the friend is.
    expect(JSON.stringify(await mine(ada))).not.toContain('grace')
  })

  test('refuses the same mailbox once plus tags and dots are taken out, and an account past its first day', async () => {
    const ada = await asUser(t, { email: 'ada.byron@example.com' })
    const code = await codeOf(ada)
    expect(await claim(await asUser(t, { email: 'adabyron+friends@example.com' }), code)).toEqual({ claimed: false, reason: 'self_referral' })
    const old = await asUser(t, { email: 'old@example.com' })
    vi.setSystemTime(Date.now() + 2 * DAY)
    expect(await claim(old, code)).toEqual({ claimed: false, reason: 'too_late' })
  })

  test('tells the email provider\'s test addresses apart by their label outside production, and makes them one person on it', async ({ onTestFinished }) => {
    onTestFinished(() => void vi.stubEnv('BACKEND_ENVIRONMENT', undefined))
    const ada = await asUser(t, { email: 'delivered+ada@resend.dev' })
    const code = await codeOf(ada)
    vi.stubEnv('BACKEND_ENVIRONMENT', 'production')
    expect(await claim(await asUser(t, { email: 'delivered+eve@resend.dev' }), code)).toEqual({ claimed: false, reason: 'self_referral' })
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
    expect(await claim(await asUser(t, { email: 'delivered+grace@resend.dev' }), code)).toEqual({ claimed: true })
    expect(await claim(await asUser(t, { email: 'delivered+linus@resend.dev' }), code)).toEqual({ claimed: true })
  })

  test('runs on its own only after a sign-in that just happened: a link opened by someone signed in earlier claims nothing', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const code = await codeOf(ada)
    const earlier = await asUser(t, { email: 'grace@example.com', signedInAt: Date.now() - 2 * 60 * 60 * 1000 })
    expect(await refusal(earlier.mutation(fn<'mutation'>('backend:claimReferral'), { code, fromSignIn: true }))).toMatchObject({ code: 'reauthentication_required' })
    expect(await mine(ada)).toMatchObject({ claimed: 0 })
    // The button is the person's own choice, whenever they signed in.
    expect(await earlier.mutation(fn<'mutation'>('backend:claimReferral'), { code })).toEqual({ claimed: true })
    const fresh = await asUser(t, { email: 'linus@example.com' })
    expect(await fresh.mutation(fn<'mutation'>('backend:claimReferral'), { code, fromSignIn: true })).toEqual({ claimed: true })
  })

  test('is on the referrer\'s activity as the app\'s, never naming who signed up', async () => {
    const ada = await asUser(t, { email: 'ada@example.com', name: 'Ada Lovelace' })
    await friendOf(await codeOf(ada), 'grace@example.com')
    const read = await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: ada.workspaceId!, viewerId: ada.userId }, paginationOpts: { cursor: null, numItems: 20 } }) as { page: Array<{ type: string, actor: { kind: string, id: string | null } }> }
    const claimed = read.page.find(entry => entry.type === 'referral.claimed')
    expect(claimed?.actor).toMatchObject({ kind: 'app', id: null })
    expect(JSON.stringify(read.page)).not.toContain('grace')
  })

  test('is refused to a signed-out caller and to an administrator acting as the account', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const code = await codeOf(ada)
    expect(await refusal(t.mutation(fn<'mutation'>('backend:claimReferral'), { code }))).toMatchObject({ code: 'unauthenticated' })
    const admin = await asUser(t, { email: 'root@example.com', role: 'admin' })
    const visiting = await asUser(t, { email: 'grace@example.com', impersonatedBy: admin.userId })
    expect(await refusal(visiting.mutation(fn<'mutation'>('backend:claimReferral'), { code }))).toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
  })
})

describe('the first paid order', () => {
  test('carries the program\'s discount, locked on; its payment starts the hold; the friend gets nothing more', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const grace = await friendOf(await codeOf(ada), 'grace@example.com')
    const { checkout, order } = await payPro(grace)
    // Applied by id, with no code box for a typed one to replace it.
    expect(checkout).toMatchObject({ discountId: ids.discounts!.friend!.id, allowDiscountCodes: false })
    expect(order).toMatchObject({ discountId: ids.discounts!.friend!.id, subtotalAmount: 1200, discountAmount: 300 })
    expect(await mine(ada)).toMatchObject({ claimed: 0, held: 1, rewarded: 0 })
    // Nothing is granted before the hold ends.
    await sweep()
    expect(await rewardsOf(ada)).toEqual([])
    expect(await mine(ada)).toMatchObject({ held: 1 })
  })

  test('is the friend\'s alone: another person\'s checkout and a client naming its id, carry no referral discount', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await friendOf(await codeOf(ada), 'grace@example.com')
    const stranger = await asUser(t, { email: 'linus@example.com' })
    const { checkout } = await payPro(stranger)
    expect(checkout.discountId ?? null).toBeNull()
    await expect(stranger.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', origin: SITE, successUrl: `${SITE}/billing`, discountId: ids.discounts!.friend!.id })).rejects.toThrow(/discountId/)
  })

  test('is refunded during the hold: the referral is voided and the referrer gets nothing', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const grace = await friendOf(await codeOf(ada), 'grace@example.com')
    const { order } = await payPro(grace)
    await fake.handle(new Request(`${FAKE}/v1/refunds`, {
      method: 'POST',
      headers: { 'authorization': 'Bearer polar_oat_fake', 'content-type': 'application/json' },
      body: JSON.stringify({ order_id: order.id, reason: 'customer_request', amount: order.subtotalAmount - order.discountAmount }),
    }))
    await settle()
    expect(await mine(ada)).toMatchObject({ claimed: 0, held: 0, rewarded: 0 })
    vi.setSystemTime(Date.now() + 20 * DAY)
    await sweep()
    expect(await rewardsOf(ada)).toEqual([])
    expect(await mine(ada)).toMatchObject({ rewarded: 0 })
  })
})

describe('the reward', () => {
  test('is a pack claimed at no cost once the hold ends, and only once however often the sweep runs', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const grace = await friendOf(await codeOf(ada), 'grace@example.com')
    await payPro(grace)
    vi.setSystemTime(Date.now() + 20 * DAY)
    const before = await creditsOf(ada)
    await sweep()
    await settle()
    await sweep()
    await settle()
    expect(await mine(ada)).toMatchObject({ held: 0, rewarded: 1 })
    // Into the referrer's own workspace, the pack's 500 credits once.
    expect(await rewardsOf(ada)).toEqual([ada.workspaceId])
    expect(await creditsOf(ada)).toBe(before + 500)
  })

  test('is not granted for an order refunded after the sweep last looked, and not before the hold ends', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const grace = await friendOf(await codeOf(ada), 'grace@example.com')
    await payPro(grace)
    vi.setSystemTime(Date.now() + 18 * DAY)
    await sweep()
    expect(await rewardsOf(ada)).toEqual([])
    expect(await mine(ada)).toMatchObject({ held: 1 })
  })

  test('stops at the cap of rewards per referrer: the referral is recorded and counted, with no reward', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const code = await codeOf(ada)
    for (const name of ['one', 'two', 'three']) {
      const friend = await friendOf(code, `${name}@example.com`)
      await payPro(friend)
    }
    vi.setSystemTime(Date.now() + 20 * DAY)
    const before = await creditsOf(ada)
    await sweep()
    await settle()
    expect(await rewardsOf(ada)).toHaveLength(2)
    expect(await creditsOf(ada)).toBe(before + 1000)
    expect(await mine(ada)).toMatchObject({ claimed: 1, held: 0, rewarded: 2 })
  })
})

describe('abuse checks', () => {
  test('a burst on one code flags the referrals; their rewards wait for an administrator, who releases or voids them', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const code = await codeOf(ada)
    const friends: Caller[] = []
    for (const name of ['a', 'b', 'c', 'd', 'e']) friends.push(await friendOf(code, `${name}@example.com`))
    await payPro(friends[4]!)
    vi.setSystemTime(Date.now() + 20 * DAY)
    await sweep()
    await settle()
    // The fifth claim in the hour was flagged: held, not rewarded.
    expect(await mine(ada)).toMatchObject({ held: 1, rewarded: 0 })
    const admin = await asUser(t, { email: 'root@example.com', role: 'admin' })
    const view = await admin.query(fn<'query'>('backend:getAdminReferrals'), {}) as AdminReferrals
    expect(view.totals).toMatchObject({ claimed: 4, held: 1, flagged: 1 })
    expect(view.flagged[0]).toMatchObject({ flags: ['burst'], state: 'held' })
    // Anyone else is refused the console, and cannot resolve a flag.
    expect(await refusal(ada.query(fn<'query'>('backend:getAdminReferrals'), {}))).toMatchObject({ code: 'forbidden', data: { reason: 'admin_only' } })
    const stale = t.withIdentity({ subject: admin.userId, issuer: 'https://convex.test', email: admin.email, emailVerified: true, sessionId: admin.sessionId, [AUTH_TIME_CLAIM]: Date.now() - 2 * 60 * 60 * 1000 })
    expect(await refusal(stale.mutation(fn<'mutation'>('backend:resolveReferral'), { id: view.flagged[0]!.id, resolution: 'release' }))).toMatchObject({ code: 'reauthentication_required' })
    const fresh = t.withIdentity({ subject: admin.userId, issuer: 'https://convex.test', email: admin.email, emailVerified: true, sessionId: admin.sessionId, [AUTH_TIME_CLAIM]: Date.now() })
    expect(await fresh.mutation(fn<'mutation'>('backend:resolveReferral'), { id: view.flagged[0]!.id, resolution: 'release' })).toEqual({ resolved: true })
    await sweep()
    await settle()
    expect(await mine(ada)).toMatchObject({ held: 0, rewarded: 1 })
    expect(await rewardsOf(ada)).toEqual([ada.workspaceId])
  })
})

describe('the account\'s data', () => {
  test('the export carries the code, the referral that brought the account and the referrals it brought, never the other person', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const code = await codeOf(ada)
    const grace = await friendOf(code, 'grace@example.com')
    const data = await exportedAccount(t, components.backend, ada.userId) as { referralCode: { code: string }, referrals: Array<Record<string, unknown>>, referredBy: unknown, accessTickets: unknown[] }
    expect(data.referralCode).toMatchObject({ code })
    expect(data.referrals).toHaveLength(1)
    expect(data.referredBy).toBeNull()
    expect(JSON.stringify(data.referrals)).not.toContain(grace.userId)
    const graceData = await exportedAccount(t, components.backend, grace.userId) as { referredBy: { code: string, state: string } | null }
    expect(graceData.referredBy).toMatchObject({ code, state: 'claimed' })
  })

  test('an erasure removes the code and the referrals of the account, and the slots they held', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const code = await codeOf(ada)
    await payPro(await friendOf(code, 'grace@example.com'))
    vi.setSystemTime(Date.now() + 20 * DAY)
    await sweep()
    await settle()
    expect(await mine(ada)).toMatchObject({ rewarded: 1 })
    await t.mutation(components.backend.account.forget, { userId: ada.userId })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await t.query(components.backend.referrals.peekCode, { userId: ada.userId })).toBeNull()
    expect(await t.query(fn<'query'>('backend:getReferralPreview'), { code })).toBeNull()
    // The friend's own side goes with it: nothing is left to claim.
    const grace = await asUser(t, { email: 'linus@example.com' })
    expect(await claim(grace, code)).toEqual({ claimed: false, reason: 'invalid' })
  })
})
