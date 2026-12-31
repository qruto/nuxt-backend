import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { createPage, setup, url } from '@nuxt/test-utils/e2e'
import type { NuxtConfig } from '@nuxt/schema'
import { OWN_GRANTABLE } from '../../src/convex/core/roles'
import { BACKEND_PAGE_DEFS, resolvedBackendPages } from '../../src/pages'
import type { BackendAppConfigInput } from '../../src/runtime/config'
import { browserOptions, engine } from './helpers/browser'
import { startConvexStub } from './helpers/convex-stub'
import { billingRead } from '../helpers/billing-reads'
import { prepareStarterVariant } from './helpers/example-app'

// Every page the module mounts, photographed: the production build of
// `templates/starter`, with `billing`, `apiKeys`, `webhooks` and `agents`
// turned on in `backend.ts` so the pricing page has plans to show, the settings
// page keys and webhooks, and the pages for AI assistants exist, against a stub deployment, signed in for the pages
// behind the auth middleware, at a phone and a desktop width, in the light
// and the dark scheme. The screenshots land in `.qa/module-pages/<engine>/` (CI uploads them
// as the `module-page-screenshots-<engine>` artifacts), so a pull request that changes
// how a packaged page looks can be compared with main by eye.
//
// `pnpm qa:screenshots` runs this file alone.

const outDir = fileURLToPath(new URL(`../../.qa/module-pages/${engine}/`, import.meta.url))

process.env.NUXT_TELEMETRY_DISABLED ||= '1'

const WIDTHS = [390, 1280] as const
const SCHEMES = ['light', 'dark'] as const

// An administrator on the admin console, a plain account everywhere else.
const USER = { id: 'user_ada', name: 'Ada Lovelace', email: 'ada@example.com', emailVerified: true, image: null, role: 'user' as string, administrator: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
const SESSION = { id: 'session_1', userId: USER.id, token: 'session-token', expiresAt: '2099-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140', activeOrganizationId: 'org_acme' }
// A second workspace, so /settings shows a row with its switch button.
const SIDE = { id: 'org_labs', name: 'Acme Labs', slug: 'acme-labs', logo: null, createdAt: Date.parse('2026-02-01') }
const WORKSPACE = { id: 'org_acme', name: 'Acme', slug: 'acme', logo: null, createdAt: Date.parse('2026-01-01') }
const MEMBERS = [
  { id: 'member_1', userId: USER.id, role: 'owner', joinedAt: Date.parse('2026-01-01'), name: USER.name, email: USER.email, image: null },
  { id: 'member_2', userId: 'user_grace', role: 'role-bookkeeper', joinedAt: Date.parse('2026-02-01'), name: 'Grace Hopper', email: 'grace@example.com', image: null },
]
const INVITATION = { id: 'inv_2', workspaceId: 'org_acme', email: 'linus@example.com', role: 'admin', inviterId: USER.id, expiresAt: Date.parse('2099-01-01') }
// The roles it made, and what a role may hold.
const ROLES = [{ id: 'role-bookkeeper', name: 'Bookkeeper', permissions: ['invoices:read', 'invoices:write', 'billing:manage'], members: 1, invitations: 0 }, { id: 'role-auditor', name: 'Auditor', permissions: ['invoices:read'], members: 0, invitations: 0 }]
const APP_PERMISSIONS = [{ name: 'invoices:read', label: 'Read invoices', role: 'member' }, { name: 'invoices:write', label: 'Create and change invoices', role: 'admin' }]
const PERMISSIONS = [...APP_PERMISSIONS, ...OWN_GRANTABLE]
// Its invite link, as its owner and as whoever holds it read it.
const INVITE_TOKEN = 'org_acme.kq3v9x7m2c5b8n1z4a6s0dfghj'

/** An unsigned JWT the Convex client can read the expiry of; the stub accepts any token. */
function convexToken(): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: USER.id, iss: 'stub', aud: 'convex', role: USER.role, ...(USER.administrator ? { administrator: true } : {}), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 })}.`
}

/** What the settings page's API keys have in common. */
const API_KEY = { status: 'active', creator: 'Ada Lovelace', createdAt: Date.parse('2026-06-01'), expiresAt: Date.parse('2099-01-01'), revokedAt: null, lastUsedAt: null, monthlyCredits: null, spent: 0, replaced: null }

const CATALOG: BackendAppConfigInput = {
  billing: {
    plans: [{ key: 'starter', blurb: 'To get going' }, { key: 'pro', blurb: 'Everything, monthly', highlight: true }],
    packs: [{ key: 'credits500' }, { key: 'export4k', blurb: 'For films and print' }, { key: 'lifetime', blurb: 'Everything in Pro, paid once' }],
  },
}

const AT = Date.parse('2026-02-01T09:12:00.000Z')
const YOU = { kind: 'you', id: USER.id, name: USER.name }
const GRACE = { kind: 'user', id: 'user_grace', name: 'Grace Hopper' }
/** One page of a list, with nothing after it. */
const onePage = (rows: object[]) => ({ page: rows, isDone: true, continueCursor: '' })
/** A row of an activity list: who did what, in the workspace. */
const activity = (type: string, actor: object, data: object = {}) => ({ id: type, type, at: AT, actor, subject: null, workspace: { id: WORKSPACE.id, name: WORKSPACE.name }, impersonated: false, targetId: null, data })
/** One page of what the billing provider lists. */
const listed = (items: object[]) => ({ items, pagination: { totalCount: items.length, maxPage: 1 } })

const stub = await startConvexStub({
  handlers: {
    'backend:getAuthUser': () => USER,
    'backend:listAdminWorkspaces': () => [{ id: WORKSPACE.id, name: WORKSPACE.name, slug: WORKSPACE.slug, role: 'owner', active: true }, { id: SIDE.id, name: SIDE.name, slug: SIDE.slug, role: 'member', active: false }],
    'backend:listWorkspaceRoles': () => ({ roles: ROLES, permissions: PERMISSIONS, assignable: ['member', 'admin', ...ROLES.map(({ id }) => id)], max: 20 }),
    'backend:getInviteLink': () => ({ state: 'active', token: INVITE_TOKEN, uses: 3, maxUses: 50, expiresAt: Date.parse('2099-01-01'), createdBy: USER.id }),
    'backend:previewInviteLink': () => ({ status: 'valid', workspace: { id: 'org_studio', name: 'Grace Studio', logo: null }, member: false }),
    'backend:listSessions': () => [{ id: SESSION.id, userAgent: SESSION.userAgent, createdAt: Date.parse(SESSION.createdAt), updatedAt: Date.parse(SESSION.updatedAt), expiresAt: Date.parse(SESSION.expiresAt), current: true }],
    'backend:listSignInAlerts': () => [{ at: AT, browser: 'Firefox', os: 'Windows', recovery: false }],
    'backend:listActivity': () => onePage([activity('auth.passkey_added', YOU)]),
    'backend:listWorkspaceActivity': () => onePage([activity('workspace.invitation_accepted', GRACE, { role: 'member' })]),
    'backend:listNotifications': () => onePage([]),
    'backend:getUnreadCount': () => ({ count: 0, more: false }),
    'backend:getOnboarding': () => ({ onboardedAt: null }),
    'backend:getAccountExport': () => ({ latest: null, remaining: 3 }),
    'backend:getEmailPreferences': () => [{ key: 'news', name: 'News', description: 'What is new in the app.', subscribed: true, pending: false }],
    'backend:listOrders': () => listed([{ id: 'order_1', reason: 'purchase', status: 'paid', amount: 2000, taxAmount: 0, refundedAmount: 0, currency: 'usd', paidAt: AT, periodStart: null, periodEnd: null, productId: 'prod_credits500', name: '500 credits', subscriptionId: null, invoiceNumber: 'A-0001', hasInvoice: true }]),
    'backend:listUsageEvents': () => listed([{ id: 'usage_1', timestamp: new Date(AT).toISOString(), name: 'credits', units: 12 }]),
    'backend:getPricing': () => ({
      plans: [
        { key: 'starter', name: 'Starter plan', description: null, retired: false, features: [], quotas: { projects: 3 }, prices: { month: { productId: 'prod_starter', amount: 900, currency: 'usd', monthly: 900, credits: { meter: 'credits', units: 100, rollover: false } }, year: { productId: 'prod_starter_year', amount: 9000, currency: 'usd', monthly: 750, savings: 16 } } },
        { key: 'pro', name: 'Pro plan', description: null, retired: false, features: ['Export your work'], quotas: { projects: 'unlimited' }, prices: { month: { productId: 'prod_pro', amount: 2900, currency: 'usd', monthly: 2900, credits: { meter: 'credits', units: 500, rollover: false } }, year: { productId: 'prod_pro_year', amount: 29000, currency: 'usd', monthly: 29000 / 12, savings: 16 } } },
      ],
      quotas: [{ key: 'projects', description: 'projects' }],
      packs: [{ key: 'credits500', productId: 'prod_credits500', name: '500 credits', description: null, amount: 2000, currency: 'usd', credits: { meter: 'credits', units: 500, rollover: true }, isBestValue: false },
        // Sold for one payment: a feature the workspace owns already, and a plan it could own.
        { key: 'export4k', productId: 'prod_export4k', name: 'Export in 4K', description: null, amount: 900, currency: 'usd', features: ['Export in 4K'], featureKeys: ['export_4k'], isBestValue: false },
        { key: 'lifetime', productId: 'prod_lifetime', name: 'Lifetime access', description: null, amount: 24900, currency: 'usd', features: ['Reports', 'Priority support'], featureKeys: ['reports', 'support'], plan: 'pro', covers: ['starter', 'pro'], isBestValue: false },
      ],
    }),
    'backend:getCredits': () => ({ meters: [{ key: 'credits', name: 'credits', balance: 120, creditedUnits: 500, consumedUnits: 380 }] }),
    'backend:getFeatures': () => ({ features: [] }),
    'backend:listGifts': () => [],
    'backend:getWorkspaces': () => ({ workspaces: [{ ...WORKSPACE, role: 'owner', roleName: null, permissions: [...PERMISSIONS.map(({ name }) => name), 'workspace:transfer'] }, { ...SIDE, role: 'member', roleName: null, permissions: ['invoices:read'] }], current: { id: WORKSPACE.id, members: MEMBERS, invitations: [INVITATION] }, received: [] }),
    // The workspace's owner: the pages show the buttons a billing manager gets.
    'backend:getBilling': () => billingRead({ owned: [{ pack: 'export4k', name: 'Export in 4K', since: Date.parse('2026-03-01') }], covered: { plans: [], packs: ['export4k'] } }),
    // An assistant whose site proves its name asks to work for the person, who connected two before.
    'backend:reviewConnection': () => ({
      kind: 'ask',
      requestId: 'request_1',
      app: { name: 'Claude', host: 'claude.ai' },
      redirect: { host: 'claude.ai', local: false },
      permissions: [{ name: 'strips:read', label: 'See your strips' }, { name: 'strips:write', label: 'Draw and change strips' }],
      workspaces: [{ id: WORKSPACE.id, name: WORKSPACE.name, permissions: ['strips:read', 'strips:write'] }, { id: SIDE.id, name: SIDE.name, permissions: ['strips:read'] }],
    }),
    'backend:listConnectedApps': () => ({
      address: 'https://acme.example/mcp',
      apps: [
        { id: 'connection_1', app: { name: 'Claude', host: 'claude.ai' }, workspace: { id: WORKSPACE.id, name: WORKSPACE.name }, permissions: [{ name: 'strips:read', label: 'See your strips' }, { name: 'strips:write', label: 'Draw and change strips' }], connectedAt: Date.parse('2026-01-05'), lastUsedAt: Date.parse('2026-01-20'), expiresAt: Date.parse('2099-01-01') },
        { id: 'connection_2', app: { name: 'Cursor', host: null }, workspace: { id: SIDE.id, name: SIDE.name }, permissions: [], connectedAt: Date.parse('2026-01-03'), lastUsedAt: Date.parse('2026-01-04'), expiresAt: Date.parse('2099-01-01') },
      ],
    }),
    // The admin console's accounts: the administrator and one other.
    'backend:listAdminUsers': () => ({
      page: [
        { id: 'user_grace', email: 'grace@example.com', name: 'Grace Hopper', image: null, role: 'user', administrator: false, banned: false, banReason: null, banExpires: null, emailVerified: true, lastSignInMethod: 'passkey', createdAt: Date.parse('2026-02-01') },
        { id: USER.id, email: USER.email, name: USER.name, image: null, role: 'admin', administrator: true, banned: false, banReason: null, banExpires: null, emailVerified: true, lastSignInMethod: 'email-otp', createdAt: Date.parse(USER.createdAt) },
      ],
      isDone: true,
      continueCursor: '',
    }),
    // The workspace's API keys: one at work, one whose secret was replaced, one that ended.
    'backend:listPermissions': () => APP_PERMISSIONS.map(({ name, label }) => ({ name, label })),
    'backend:listApiKeys': () => ({
      keys: [
        { ...API_KEY, id: 'key_1', name: 'Website', permissions: ['invoices:read'], start: 'acme_live_9fK2xQ', end: 'Zb41', lastUsedAt: Date.parse('2026-06-30') },
        { ...API_KEY, id: 'key_2', name: 'Bookkeeping', permissions: ['invoices:read', 'invoices:write'], start: 'acme_live_Tc7mRa', end: 'p0Ws', monthlyCredits: 500, spent: 120, replaced: { end: 'Hq8d', expiresAt: Date.parse('2099-01-02'), lastUsedAt: Date.parse('2026-06-29') } },
        { ...API_KEY, id: 'key_3', name: 'Import of the old invoices', permissions: ['invoices:write'], start: 'acme_live_Lw3nVe', end: 'x7Gy', status: 'revoked', revokedAt: Date.parse('2026-06-15') },
      ],
      assignable: APP_PERMISSIONS.map(({ name }) => name),
      max: 50,
      maxDays: 365,
      credits: true,
    }),
    'backend:listWebhookEndpoints': () => ({
      endpoints: [
        { id: 'webhook_1', url: 'https://hooks.acme.com/invoices', description: 'Accounting', events: [], createdAt: Date.parse('2026-06-01') },
        { id: 'webhook_2', url: 'https://acme.example/news', events: ['invoice.paid'], failingSince: Date.parse('2026-12-30'), createdAt: Date.parse('2026-07-01') },
      ],
      events: [{ type: 'invoice.created', label: 'An invoice is created' }, { type: 'invoice.paid', label: 'An invoice is paid' }],
      max: 20,
    }),
    // Anything else a page subscribes to answers empty rather than failing.
    '*': () => null,
  },
})

/** The login page is shown signed out (signed in, it sends the visitor on); every other page signed in. */
let signedIn = true

stub
  .route('GET /api/auth/get-session', () => ({ body: signedIn ? { session: SESSION, user: USER } : null }))
  .route('GET /api/auth/convex/token', () => ({ body: { token: signedIn ? convexToken() : null } }))
  .route('GET /api/auth/organization/get-active-member', () => ({ body: { id: 'member_1', organizationId: WORKSPACE.id, userId: USER.id, role: 'owner' } }))
  .route('GET /api/auth/passkey/list-user-passkeys', () => ({ body: [] }))
  .route('GET /api/auth/list-sessions', () => ({ body: [SESSION] }))
  .route('GET /api/auth/organization/get-invitation', () => ({ body: { id: 'inv_1', organizationName: 'Acme', inviterEmail: 'grace@example.com', role: 'member', status: 'pending' } }))

const app = prepareStarterVariant('screenshots', `billing: { catalog: {}, lifecycle: { cancelPage: true } }, permissions: { 'invoices:read': 'Read invoices', 'invoices:write': 'Create and change invoices' }, apiKeys: {}, webhooks: { events: { 'invoice.created': 'An invoice is created', 'invoice.paid': 'An invoice is paid' } }, agents: {}`)
const rootDir = app.rootDir

afterAll(async () => {
  await stub.close()
  app.cleanup()
})

await setup({
  rootDir,
  server: true,
  browser: true,
  browserOptions,
  setupTimeout: 600_000,
  nuxtConfig: {
    telemetry: false,
    backend: { url: stub.url, devtools: false },
    // The stub answers both the client and the HTTP routes, so the site origin is its own.
    convex: { siteUrl: stub.url },
    appConfig: { backend: CATALOG } as unknown as NuxtConfig['appConfig'],
    // Every shot is a full page load from this one address, each with its
    // auth calls: past 150 requests in five minutes, nuxt-security's
    // per-address limit refuses the last shots' session reads, and they
    // land on the sign-in page.
    security: { rateLimiter: false },
  },
})

const pages = resolvedBackendPages(undefined)

/** What each page renders once its data arrived: a component that failed renders its title alone. */
const READY: Record<string, string> = {
  login: '[data-auth="form"]',
  pricing: '[data-pricing="plan"]',
  settings: '[data-settings="section-credits"]',
  profile: '[data-profile="root"]',
  security: '[data-security="session"]',
  acceptInvitation: '[data-invitation="ready"]',
  join: '[data-state="ready"]',
  admin: '[data-admin="user"]',
  connect: '[data-connect="permission"]',
  connectedApps: '[data-connected-apps="app"]',
  cancel: '[data-cancel="form"]',
}
const shots = BACKEND_PAGE_DEFS.flatMap(def => WIDTHS.flatMap(width => SCHEMES.map(scheme => ({ key: def.key, path: pages[def.key], width, scheme }))))

describe('module pages, photographed', { timeout: 120_000 }, () => {
  mkdirSync(outDir, { recursive: true })

  it.each(shots)('$key at $width px, $scheme', async ({ key, path, width, scheme }) => {
    signedIn = key !== 'login'
    USER.role = key === 'admin' ? 'admin' : 'user'
    USER.administrator = key === 'admin'
    const page = await createPage()
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    const query = key === 'acceptInvitation' ? '?id=inv_1' : key === 'join' ? `#${INVITE_TOKEN}` : ''
    const response = await page.goto(url(`${path}${query}`), { waitUntil: 'hydration' })
    // Nothing redirects: the protected pages see a session, the login page none.
    expect(new URL(page.url()).pathname, `${key} redirected`).toBe(path)
    expect(response?.status(), key).toBeLessThan(500)
    await page.waitForSelector(READY[key] ?? 'main', { timeout: 15_000 })
    await page.waitForLoadState('networkidle')
    expect(await page.getByRole('alert').filter({ hasText: 'Something went wrong' }).count(), `${key} shows an error`).toBe(0)
    await page.screenshot({ path: `${outDir}${key}-${width}-${scheme}.png`, fullPage: true })
    // Nothing sideways, down to the narrowest screen WCAG 1.4.10 names.
    if (width === 390) {
      for (const narrow of [390, 320]) {
        await page.setViewportSize({ width: narrow, height: 900 })
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${key} scrolls sideways at ${narrow} px`).toBeLessThanOrEqual(narrow)
      }
    }
    await page.close()
  })
})
