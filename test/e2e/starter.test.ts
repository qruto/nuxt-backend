import { existsSync, readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, createPage, fetch, setup, url, useTestContext } from '@nuxt/test-utils/e2e'
import type { NuxtConfig } from '@nuxt/schema'
import type { Page } from 'playwright-core'
import type { BackendAppConfigInput } from '../../src/runtime/config'
import { axeViolations } from './helpers/axe'
import { browserOptions } from './helpers/browser'
import { startConvexStub } from './helpers/convex-stub'
import { appFiles, prepareStarterVariant } from './helpers/example-app'
import { billingRead, subscriptionRead } from '../helpers/billing-reads'
import { leaksIn, leaksUnder, plantSecrets } from '../helpers/public-secrets'

// Full production build + serve of `templates/starter` — the out-of-the-box
// app (`modules: ['nuxt-backend']`, scaffolded backend, no custom code),
// with `billing` and `referrals` turned on in `backend.ts` as the
// Quickstart's second checkpoint does (the starter itself sells nothing) —
// against a stub deployment: the module's ready-made pages over SSR, the
// auth middleware, the Better Auth proxy, the Convex-aware CSP, and a browser leg that
// drives the passwordless sign-in form and a live query through the stub's
// sync WebSocket, then checks each step a signed-out visitor reaches with
// axe-core, in the light and the dark scheme.

// Keep Nuxt's telemetry out of the build entirely (it is also disabled via
// config below) — a build must not touch the example app, and the run
// asserts exactly that.
process.env.NUXT_TELEMETRY_DISABLED ||= '1'

/**
 * The pricing copy (`appConfig.backend.billing`) — names, prices and
 * credits resolve live from `backend:getPricing` (canned below).
 */
const CATALOG: BackendAppConfigInput = {
  billing: {
    plans: [{ key: 'pro', blurb: 'Everything, monthly', highlight: true }],
    packs: [{ key: 'credits500' }],
  },
}

/** Canned `backend:getPricing` result: Pro by the month and the year, and one pack. */
const PRICING = {
  plans: [{
    key: 'pro',
    name: 'Pro plan',
    description: null,
    retired: false,
    features: ['Priority support'],
    prices: {
      month: { productId: 'prod_pro', amount: 2900, currency: 'usd', monthly: 2900, credits: { meter: 'credits', units: 500, rollover: false } },
      year: { productId: 'prod_pro_year', amount: 29000, currency: 'usd', monthly: 29000 / 12, savings: 16, credits: { meter: 'credits', units: 6000, rollover: false } },
    },
  }],
  packs: [{ key: 'credits500', productId: 'prod_credits500', name: '500 credits', description: null, amount: 2000, currency: 'usd', credits: { meter: 'credits', units: 500, rollover: true }, isBestValue: false }],
}

const stub = await startConvexStub({
  handlers: {
    'backend:getPricing': () => PRICING,
    // `useCredits()` subscribes unconditionally; signed out there is no balance.
    'backend:getCredits': () => null,
    // The page a referral link opens reads this on the server too.
    'backend:getReferralPreview': ({ code }: { code: string }) => (code === 'ADA123' ? { inviter: 'Ada', program: { referred: { kind: 'trial', days: 14 }, referrer: null, holdDays: 30, caps: { perReferrer: null, perMonth: null } } } : null),
  },
})

// The page guard: a page the starter does not ship, mounted behind one rule
// of each kind: /members-only (`role: 'admin'`), /subscribers-only
// (`feature: 'priority-support'`, which the admin's plan includes),
// /owners-only (`permission: 'workspace:transfer'`) and /console (`admin: true`, hidden),
// which the support account passes: an administrator by the auth server's
// word, as with `adminRoles: ['support']`. The starter has no error.vue, so
// the module's own error page renders the 403 with <AccessDenied>. A session
// cookie names who is signed in, and the stub answers the token, the
// session, what they may do in the active workspace and the plan's features for it;
// every other request stays signed out, as the rest of this file expects.
// The session `outage` meets a backend that answers with failures of its own.
const GUARDED_PAGE = fileURLToPath(new URL('../fixtures/access/members-only.vue', import.meta.url))
const SENSITIVE_PAGE = fileURLToPath(new URL('../fixtures/access/sensitive-page.vue', import.meta.url))
const SIGNED_IN = { member: 'user', admin: 'admin', support: 'support' } as const
/** Who a request's session cookie signs in, if anyone. */
const whoIs = (cookie: string | string[] | undefined): keyof typeof SIGNED_IN | undefined =>
  String(cookie ?? '').match(/better-auth\.session_token=(member|admin|support)\b/)?.[1] as keyof typeof SIGNED_IN | undefined
const accountOf = (who: keyof typeof SIGNED_IN) => ({ id: `user_${who}`, name: 'Ada Lovelace', email: 'ada@example.com', emailVerified: true, image: null, role: SIGNED_IN[who], administrator: who !== 'member', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' })
/** An unsigned JWT with the claims the auth server puts on a session's token. */
function sessionToken(who: keyof typeof SIGNED_IN): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const { id, image: _image, ...claims } = accountOf(who)
  const now = Math.floor(Date.now() / 1000)
  // `iat` and `exp` both: the Convex client schedules the refresh from the two, and logs an error without either.
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: id, ...claims, iat: now, exp: now + 3600 })}.`
}
const OUTAGE = /better-auth\.session_token=outage\b/
const FAILURE = { status: 503, body: { message: 'Service Unavailable' } }
/** Whose session a call's token is. */
const subjectOf = (token: string | undefined): string | undefined =>
  token ? JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')).sub : undefined
stub
  .route('GET /api/auth/convex/token', (request) => {
    if (OUTAGE.test(request.headers.cookie ?? '')) return FAILURE
    const who = whoIs(request.headers.cookie)
    return { body: { token: who ? sessionToken(who) : null } }
  })
  .route('GET /api/auth/get-session', (request) => {
    if (OUTAGE.test(request.headers.cookie ?? '')) return FAILURE
    const who = whoIs(request.headers.cookie)
    return { body: who ? { user: accountOf(who), session: { id: `session_${who}`, userId: `user_${who}`, expiresAt: '2099-01-01T00:00:00.000Z' } } : null }
  })
  // The admin owns the active workspace; the member is a member of it.
  .route('GET /api/auth/organization/get-active-member', (request) => {
    const who = whoIs(request.headers.cookie)
    return { body: who ? { id: `member_${who}`, organizationId: 'org_1', userId: `user_${who}`, role: who === 'admin' ? 'owner' : 'member' } : null }
  })
  // Both belong to the one workspace: the switcher lists it.
  .on('backend:getWorkspaces', (_args, call) => {
    const role = subjectOf(call.token) === 'user_admin' ? 'owner' : 'member'
    return { workspaces: [{ id: 'org_1', name: 'Acme', slug: 'acme', logo: null, createdAt: 0, role, roleName: null, permissions: role === 'owner' ? ['workspace:transfer'] : [] }], current: { id: 'org_1', members: [], invitations: [] }, received: [] }
  })
  // The browser reports its time zone after a sign-in, for the email sending rules.
  .on('backend:recordTimeZone', () => null)
  // The admin's plan is Pro and includes priority support; the member has none.
  .on('backend:getBilling', (_args, call) => billingRead({ subscription: subjectOf(call.token) === 'user_admin' ? subscriptionRead('pro') : null }))
  .on('backend:getFeatures', (_args, call) => {
    return { benefits: subjectOf(call.token) === 'user_admin' ? [{ benefitId: 'benefit_priority', metadata: { key: 'priority-support' } }] : [] }
  })
// The keys the stub answers for: the pricing page, the referral link's
// offer and the plan feature read the namespaces they turn on.
const app = prepareStarterVariant('starter', 'billing: { catalog: {} }, referrals: {}')
const rootDir = app.rootDir
afterAll(async () => {
  await stub.close()
  app.cleanup()
})

// Snapshot before the build so the run can prove it wrote nothing into the app.
const filesBeforeBuild = appFiles(rootDir)

// A made-up value for every secret the deployment reads, in the env the build
// runs in: the public output is then searched for each (S13).
const secrets = plantSecrets()
afterAll(secrets.restore)

await setup({
  rootDir,
  server: true,
  browser: true,
  browserOptions,
  // The production build takes ~15s here; the margin is for slower CI runners.
  setupTimeout: 600_000,
  nuxtConfig: {
    telemetry: false,
    // A production build names no element in a hydration mismatch; with this,
    // the error a browser test collects says which node and what differed.
    debug: { hydration: true },
    backend: {
      url: stub.url,
      devtools: false,
    },
    // The stub answers both the client and the HTTP routes, so the site origin is its own.
    convex: { siteUrl: stub.url },
    // Widened through `unknown`: the override is typed as the *resolved* app
    // config, whose empty defaults narrow the catalog arrays to `never[]` —
    // `CATALOG` is checked against the module's input contract instead.
    appConfig: { backend: CATALOG } as unknown as NuxtConfig['appConfig'],
    hooks: {
      'pages:extend'(pages) {
        pages.push(
          { name: 'members-only', path: '/members-only', file: GUARDED_PAGE, meta: { auth: { role: 'admin' } } },
          { name: 'subscribers-only', path: '/subscribers-only', file: GUARDED_PAGE, meta: { auth: { feature: 'priority-support' } } },
          { name: 'owners-only', path: '/owners-only', file: GUARDED_PAGE, meta: { auth: { permission: 'workspace:transfer' } } },
          { name: 'console', path: '/console', file: GUARDED_PAGE, meta: { auth: { admin: true, hidden: true } } },
          { name: 'sensitive', path: '/sensitive', file: SENSITIVE_PAGE, meta: { auth: true } },
        )
      },
    },
  },
})

const origin = () => new URL(url('/')).origin
const stubHost = new URL(stub.url).host

/**
 * `pageerror` events, error-level console output, and WebSocket failures,
 * collected from page creation on. `frames` keeps the sync traffic for
 * diagnostics.
 */
function collectBrowserErrors(page: Page): { errors: string[], frames: string[] } {
  const errors: string[] = []
  const frames: string[] = []
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    const text = message.text()
    if (message.type() === 'error') errors.push(`console.error: ${text}`)
    else frames.push(`console.${message.type()}: ${text.slice(0, text.startsWith('[hydration node]') ? 1200 : 200)}`)
  })
  // A hydration warning passes its node, which the log shows only as a
  // handle, and Vue replaces the node right after: print the markup around
  // it from the page, while it is still there.
  void page.addInitScript(() => {
    const warn = console.warn
    console.warn = (...args: unknown[]) => {
      warn(...args)
      const node = args.find((arg): arg is Node => arg instanceof Node)
      if (node && String(args[0]).includes('Hydration')) console.info(`[hydration node] ${(node instanceof Element ? node : node.parentElement)?.outerHTML.slice(0, 1200)}`)
    }
  })
  page.on('websocket', (socket) => {
    frames.push(`open ${socket.url()}`)
    socket.on('framesent', frame => frames.push(`→ ${String(frame.payload).slice(0, 200)}`))
    socket.on('framereceived', frame => frames.push(`← ${String(frame.payload).slice(0, 200)}`))
    socket.on('socketerror', error => errors.push(`websocket: ${error}`))
    socket.on('close', () => frames.push('close'))
  })
  return { errors, frames }
}

const PLAN = '[data-pricing="plan"]'

describe('templates/starter (production build)', { timeout: 60_000 }, () => {
  it('server-renders the home page with no credit balance for a visitor nobody knows yet', async () => {
    const html = await (await fetch('/')).text()
    expect(html).toContain('data-credits="live"')
    expect(html).not.toContain('data-credits="banner"')
  })

  it('puts the catalog\'s prices on the home page, in its HTML, in the frame of the public pages', async () => {
    const html = await $fetch<string>('/')
    expect(html).toContain('data-pricing="table"')
    expect(html).toContain('Pro plan')
    expect(html).toContain('$29')
    // A plan is on sale, so there is one to cancel.
    expect(html).toContain('Can I cancel my plan?')
    for (const path of ['/', '/pricing', '/blog', '/legal/terms']) expect(await $fetch<string>(path), path).toContain('class="footer"')
    expect(await $fetch<string>('/login')).not.toContain('class="footer"')
  })

  it('hydrates the prices once they come into view, and then marks the plan a signed-in person is on', async () => {
    const page = await createPage()
    const { errors, frames } = collectBrowserErrors(page)
    await signInAs(page, 'admin')
    await page.goto(url('/'), { waitUntil: 'hydration' })
    await page.waitForLoadState('networkidle')
    expect(await page.locator(PLAN).count()).toBe(1)
    expect(await page.locator(`${PLAN}[data-current]`).count(), 'the prices wait below the fold').toBe(0)
    await page.locator(PLAN).scrollIntoViewIfNeeded()
    await page.waitForSelector(`${PLAN}[data-current]`, { timeout: 15_000 })
    expect(errors, JSON.stringify(frames, null, 1)).toEqual([])
    await page.close()
  })

  it('asks the auth routes of a signed-in page for the session and its token, and reads the workspaces over the open connection', async () => {
    const page = await createPage()
    const asked: string[] = []
    page.on('request', (request) => {
      const { pathname } = new URL(request.url())
      if (pathname.startsWith('/api/auth/')) asked.push(pathname.slice('/api/auth'.length))
    })
    await signInAs(page, 'member')
    await page.goto(url('/app'), { waitUntil: 'hydration' })
    await page.waitForLoadState('networkidle')
    expect(await page.getAttribute('[data-shell="switcher-button"]', 'aria-label')).toBe('Acme, switch workspace')
    expect(asked.sort()).toEqual(['/convex/token', '/get-session'])
    await page.close()
  })

  it('writes the blog to files, the newest post first, and has no page for a post that is not there', async () => {
    const publicDir = join(useTestContext().nuxt!.options.nitro.output!.dir!, 'public')
    const posts = ['/blog/first-post', '/blog/what-to-write']
    for (const path of ['/blog', ...posts]) expect(existsSync(join(publicDir, path, 'index.html')), path).toBe(true)
    const index = await $fetch<string>('/blog')
    const order = posts.map(path => index.indexOf(`href="${path}"`))
    expect(order[0]).toBeGreaterThan(-1)
    expect(order[1]).toBeGreaterThan(order[0]!)
    expect(await $fetch<string>(posts[0]!)).toContain('<meta property="og:type" content="article">')
    expect((await fetch('/blog/nope')).status).toBe(404)
  })

  it('lists the public pages and each post in the sitemap, and no page behind a sign-in', async () => {
    const sitemap = await $fetch<string>('/sitemap.xml', { responseType: 'text' })
    const paths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => new URL(match[1]!).pathname)
    expect(paths).toEqual(expect.arrayContaining(['/', '/pricing', '/blog', '/blog/first-post', '/blog/what-to-write', '/legal/privacy']))
    for (const path of ['/app', '/login', '/settings', '/members-only']) expect(paths, path).not.toContain(path)
    expect(await $fetch<string>('/robots.txt', { responseType: 'text' })).toMatch(/^Sitemap: \S+\/sitemap\.xml$/m)
  })

  it('server-renders the ready-made login page with the passwordless form', async () => {
    const response = await fetch('/login')
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('data-auth="page"')
    expect(html).toContain('data-auth="form"')
    // The first step offers both passwordless routes.
    expect(html).toContain('data-auth="passkey-sign-in"')
    expect(html).toContain('data-auth="otp-start"')
  })

  it('server-renders the pricing page with its prices in the HTML, and its meta description', async () => {
    const html = await $fetch<string>('/pricing?utm_source=newsletter')
    expect(html).toContain('data-pricing="page"')
    expect(html).toContain('data-pricing="table"')
    expect(html).toContain('data-pricing="header"')
    // The pricing is read on the server (one HTTP query) and rendered: a
    // visitor and a crawler get the plans, not a loading state.
    expect(html).not.toContain('data-pricing="loading"')
    expect(html).toContain('data-pricing="plan"')
    expect(html).toContain('Pro plan')
    expect(html).toContain('$29')
    expect(html).toContain('data-pricing="interval"')
    expect(html).toContain('500 credits / month')
    // The sign-in link returns to this very address, campaign included.
    expect(html).toContain('href="/login?redirect=%2Fpricing%3Futm_source%3Dnewsletter%26plan%3Dpro%26interval%3Dmonth"')
    expect(html).toContain('<meta name="description" content="Plans and prices.">')
    // No SEO module in the starter: no Open Graph tags, no structured data.
    expect(html).not.toContain('application/ld+json')
    expect(stub.calls.some(call => call.path === 'backend:getPricing' && call.transport === 'http')).toBe(true)
  })

  it('puts a referral link\'s offer in the first paint, and says a code that is none no longer works', async () => {
    const html = await $fetch<string>('/r/ADA123')
    expect(html).toContain('data-state="ready"')
    expect(html).toContain('Ada invited you.')
    expect(html).not.toContain('Checking the link')
    expect(stub.calls.some(call => call.path === 'backend:getReferralPreview' && call.transport === 'http')).toBe(true)

    const unknown = await $fetch<string>('/r/NOPE')
    expect(unknown).toContain('data-state="invalid"')
    expect(unknown).toContain('This link no longer works.')
  })

  it('redirects signed-out visitors from a protected page to the login page with a return path', async () => {
    const response = await fetch('/settings', { redirect: 'manual' })
    expect(response.status).toBe(302)
    const location = response.headers.get('location')
    expect(location).toBeTruthy()
    const target = new URL(location!, origin())
    expect(target.origin).toBe(origin())
    expect(target.pathname).toBe('/login')
    expect(target.searchParams.get('redirect')).toBe('/settings')
    // The guard asked the deployment for the session token — through the site URL.
    expect(stub.requests.some(r => r.url === '/api/auth/convex/token')).toBe(true)
  })

  it('answers a signed-in person who fails a page\'s rules with a 403 that renders <AccessDenied>', async () => {
    // A browser's request: an HTML page, not the JSON error a script gets.
    const response = await fetch('/members-only?tab=roles', { headers: { cookie: 'better-auth.session_token=member', accept: 'text/html' } })
    expect(response.status).toBe(403)
    const html = await response.text()
    expect(html).toContain('data-access="root"')
    expect(html).toContain('data-access="reason"')
    expect(html).not.toContain('data-members-only')
    // The error's data, in the payload, carries the rule failed and the page
    // asked for (with its slash escaped): where another account returns to.
    expect(html).toContain('"reason":')
    expect(html).toContain('members-only?tab=roles')
  })

  it('says that a page can\'t load right now while the backend fails, with no detour to the sign-in page', async () => {
    const response = await fetch('/members-only', { headers: { cookie: 'better-auth.session_token=outage', accept: 'text/html' }, redirect: 'manual' })
    expect(response.status).toBe(503)
    const html = await response.text()
    expect(html).toContain('data-unavailable="retry"')
    expect(html).not.toContain('data-members-only')
    // A hidden page stays hidden.
    expect((await fetch('/console', { headers: { cookie: 'better-auth.session_token=outage', accept: 'text/html' }, redirect: 'manual' })).status).toBe(404)
  })

  it('opens a page with rules to a person who passes them, and keeps the render out of every cache', async () => {
    const response = await fetch('/members-only', { headers: { cookie: 'better-auth.session_token=admin' } })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.text()).toContain('data-members-only')
  })

  it.each([
    { page: '/subscribers-only', rule: 'a plan feature, read from the deployment as the person', workspace: false },
    { page: '/owners-only', rule: 'what only a workspace\'s owner may do, read from the deployment as the person', workspace: true },
  ])('decides $rule on a server render', async ({ page, workspace }) => {
    const refused = await fetch(page, { headers: { cookie: 'better-auth.session_token=member', accept: 'text/html' } })
    expect(refused.status).toBe(403)
    const html = await refused.text()
    expect(html).toContain('data-access="root"')
    // Only a workspace refusal offers the workspace switcher.
    expect(html.includes('data-access="switch-workspace"')).toBe(workspace)
    expect(html).not.toContain('data-members-only')
    const opened = await fetch(page, { headers: { cookie: 'better-auth.session_token=admin' } })
    expect(opened.status).toBe(200)
    expect(await opened.text()).toContain('data-members-only')
  })

  it('opens a hidden page for administrators to each one the server names, and is a missing page to anyone else', async () => {
    const opened = await fetch('/console', { headers: { cookie: 'better-auth.session_token=support' } })
    expect(opened.status).toBe(200)
    expect(await opened.text()).toContain('data-members-only')
    for (const cookie of ['better-auth.session_token=member', '']) {
      const refused = await fetch('/console', { headers: { cookie, accept: 'text/html' }, redirect: 'manual' })
      expect(refused.status, cookie || 'signed out').toBe(404)
      const html = await refused.text()
      expect(html).not.toContain('data-members-only')
      expect(html).not.toContain('data-access=')
    }
  })

  it('sends a signed-out visitor from a page with rules to sign in, with the way back', async () => {
    const response = await fetch('/members-only', { redirect: 'manual' })
    expect(response.status).toBe(302)
    const target = new URL(response.headers.get('location')!, origin())
    expect(target.pathname).toBe('/login')
    expect(target.searchParams.get('redirect')).toBe('/members-only')
  })

  it('serves no endpoint for AI assistants and no OAuth discovery: its backend has no `agents`', async () => {
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server']) {
      expect((await fetch(path)).status, path).toBe(404)
    }
    const response = await fetch('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept': 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0.0.0' } } }),
    })
    expect(response.status).toBe(404)
  })

  it('proxies /api/auth/** to the site URL with the Better Auth forwarding headers', async () => {
    const before = stub.requests.length
    const response = await fetch('/api/auth/get-session', {
      headers: { cookie: 'better-auth.session_token=xyz' },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toBeNull()

    const forwarded = stub.requests.slice(before).find(r => r.url === '/api/auth/get-session')
    expect(forwarded).toBeDefined()
    expect(forwarded!.method).toBe('GET')
    expect(forwarded!.headers.cookie).toBe('better-auth.session_token=xyz')
    expect(forwarded!.headers.host).toBe(stubHost)
    expect(forwarded!.headers['x-better-auth-forwarded-host']).toBe(new URL(origin()).host)
    expect(forwarded!.headers['x-better-auth-forwarded-proto']).toBe('http')
  })

  // Issue #19: 0.1.0 relayed a deployment's gzip-encoded auth response as
  // plain bytes still labelled `content-encoding: gzip`, and the browser
  // failed every sign-in with ERR_CONTENT_DECODING_FAILED. Read raw, with no
  // client that decodes for us, the header and the bytes have to agree.
  it('relays a compressed auth response with no stale content-encoding', async () => {
    const answer = { token: 'session-token', user: { id: 'user_1', email: 'ada@example.com' } }
    stub.route('POST /api/auth/sign-in/email-otp', () => ({
      // Compressed whatever the request accepted, as a deployment may.
      headers: { 'Content-Encoding': 'gzip', 'Set-Cookie': 'better-auth.session_token=abc; Path=/; HttpOnly' },
      raw: gzipSync(JSON.stringify(answer)),
    }))
    const relayed = await new Promise<{ status: number, headers: Record<string, string | string[] | undefined>, bytes: Buffer }>((resolve, reject) => {
      const outgoing = httpRequest(url('/api/auth/sign-in/email-otp'), { method: 'POST', headers: { 'content-type': 'application/json', 'accept-encoding': 'gzip, deflate, br' } }, (incoming) => {
        const chunks: Buffer[] = []
        incoming.on('data', chunk => chunks.push(chunk as Buffer))
        incoming.on('end', () => resolve({ status: incoming.statusCode ?? 0, headers: incoming.headers, bytes: Buffer.concat(chunks) }))
        incoming.on('error', reject)
      })
      outgoing.on('error', reject)
      outgoing.end(JSON.stringify({ email: 'ada@example.com', otp: '123456' }))
    })
    expect(relayed.status).toBe(200)
    const encoding = relayed.headers['content-encoding']
    expect([undefined, 'identity', 'gzip'], `content-encoding: ${encoding}`).toContain(encoding)
    // Whatever the relay says the bytes are, they are: decoded with what it names, they are the answer.
    const decoded = encoding === 'gzip' ? gunzipSync(relayed.bytes) : relayed.bytes
    expect(JSON.parse(decoded.toString('utf8'))).toEqual(answer)
    const length = relayed.headers['content-length']
    if (length !== undefined) expect(Number(length)).toBe(relayed.bytes.length)
    expect(String(relayed.headers['set-cookie'])).toContain('better-auth.session_token=abc')
  })

  it('applies the Convex-aware CSP: connect-src carries the deployment over HTTP and WebSocket', async () => {
    const response = await fetch('/login')
    const csp = response.headers.get('content-security-policy')
    expect(csp).toBeTruthy()
    const connectSrc = csp!.split(';').map(d => d.trim()).find(d => d.startsWith('connect-src'))
    expect(connectSrc).toBeDefined()
    expect(connectSrc).toContain(`http://${stubHost}`)
    expect(connectSrc).toContain(`ws://${stubHost}`)
    expect(csp).toMatch(new RegExp(`img-src[^;]*http://${stubHost.replace('.', '\\.')}`))
  })

  it('lets other sites load nuxt-og-image\'s images, and keeps same-origin everywhere else', async () => {
    const og = await fetch('/_og/s/og.png')
    expect(og.headers.get('cross-origin-resource-policy')).toBe('cross-origin')
    const page = await fetch('/login')
    expect(page.headers.get('cross-origin-resource-policy')).toBe('same-origin')
  })

  it('writes nothing into the example app (zero scaffold writes)', () => {
    // The generated api the test itself provisions, and the build's own output, are left out.
    expect(appFiles(rootDir)).toEqual(filesBeforeBuild)
  })
})

// S13: nothing a browser can download names a secret, a key prefix or one of
// the values planted above: neither the files the build puts in public/ nor
// the server-rendered pages, which carry the public runtime config.
describe('templates/starter, its public output', { timeout: 60_000 }, () => {
  it('names no secret env name, no key prefix and no secret value', async () => {
    const publicDir = join(useTestContext().nuxt!.options.nitro.output!.dir!, 'public')
    const pages = await Promise.all(['/', '/login', '/pricing'].map(async path => [path, await $fetch<string>(path)] as const))
    expect(pages.every(([, html]) => html.includes('__NUXT')), 'the pages carry their payload').toBe(true)
    expect(leaksUnder(publicDir, secrets.values)).toEqual([])
    expect(pages.flatMap(([path, html]) => leaksIn(html, secrets.values).map(what => `${path}: ${what}`))).toEqual([])
  })
})

describe('templates/starter in a browser', { timeout: 90_000 }, () => {
  it('signs in with an email code: the form advances once the deployment accepted the OTP request', async () => {
    const page = await createPage()
    const { errors } = collectBrowserErrors(page)
    await page.goto(url('/login'), { waitUntil: 'hydration' })

    await page.click('[data-auth="otp-start"]')
    await page.fill('[data-auth="input-email"]', 'ada@example.com')
    const before = stub.requests.length
    await page.click('[data-auth="submit"]')
    await page.waitForSelector('[data-auth="step-verify-code"]')

    expect(await page.textContent('[data-auth="sent-note"]')).toContain('ada@example.com')
    const otpRequests = stub.requests.slice(before).filter(r => r.url === '/api/auth/email-otp/send-verification-otp')
    expect(otpRequests).toHaveLength(1)
    expect(otpRequests[0]!.method).toBe('POST')
    expect(JSON.parse(otpRequests[0]!.body)).toMatchObject({ email: 'ada@example.com', type: 'sign-in' })
    // The browser talks to the app origin; the proxy stamps the forwarding headers.
    expect(otpRequests[0]!.headers['x-better-auth-forwarded-host']).toBe(new URL(origin()).host)

    expect(errors).toEqual([])
    await page.close()
  })

  it('renders live pricing from the deployment over the sync WebSocket', async () => {
    const page = await createPage()
    const { errors, frames } = collectBrowserErrors(page)
    await page.goto(url('/pricing'), { waitUntil: 'hydration' })

    const rendered = await page.waitForSelector('[data-pricing="plan"]', { timeout: 15_000 }).then(() => true, () => false)
    const state = await page.evaluate(() => {
      interface NuxtAppLike {
        $config?: { public?: { convex?: unknown } }
        $convex?: { connectionState?: () => unknown }
        vueApp?: { _context?: { provides?: object } }
      }
      const app = (window as unknown as { useNuxtApp?: () => NuxtAppLike }).useNuxtApp?.()
      return {
        publicConvex: app?.$config?.public?.convex,
        connection: app?.$convex?.connectionState?.(),
        provides: Object.getOwnPropertySymbols(app?.vueApp?._context?.provides ?? {}).map(symbol => symbol.description),
        html: document.querySelector('[data-pricing="page"]')?.outerHTML.slice(0, 600) ?? document.body.innerHTML.slice(0, 600),
      }
    })
    // Everything needed to tell a stub, transport, or hydration problem apart.
    const diagnostics = `browser errors: ${JSON.stringify(errors)}\nbrowser log: ${JSON.stringify(frames, null, 1)}\nstub calls: ${JSON.stringify(stub.calls)}\nstate: ${JSON.stringify(state, null, 1)}`
    expect(rendered, diagnostics).toBe(true)
    expect(await page.textContent('[data-pricing="plan-name"]')).toContain('Pro plan')
    expect(await page.textContent('[data-pricing="plan-price"]')).toContain('29')
    expect(await page.textContent('[data-pricing="pack-name"]')).toContain('500 credits')
    // Signed out: the plan action is a sign-in link that returns here, to the plan and interval picked.
    const signIn = await page.getAttribute('[data-pricing="plan-action"][data-intent="sign-in"]', 'href')
    expect(signIn).toBe('/login?redirect=%2Fpricing%3Fplan%3Dpro%26interval%3Dmonth')

    // The server's read rides in the payload; the page then stays live over the socket.
    const pricingCalls = stub.calls.filter(c => c.path === 'backend:getPricing' && c.transport === 'ws')
    expect(pricingCalls.length).toBeGreaterThan(0)
    expect(pricingCalls[0]!.kind).toBe('query')

    expect(errors).toEqual([])
    await page.close()
  })
})

/** Sign a browser page in as `who`, through the session cookie the stub reads. */
const signInAs = (page: Page, who: keyof typeof SIGNED_IN | 'outage') => page.context().addCookies([{ name: 'better-auth.session_token', value: who, url: origin() }])

describe('the page guard in a browser', { timeout: 90_000 }, () => {
  it('shows <AccessDenied> for a navigation its rules refuse, keeping the page\'s path', async () => {
    const page = await createPage()
    const { errors, frames } = collectBrowserErrors(page)
    await signInAs(page, 'member')
    await page.goto(url('/'), { waitUntil: 'hydration' })
    // The navigation rejects with the 403, as a <NuxtLink> would swallow it.
    await page.evaluate(() => (document.querySelector('#__nuxt') as unknown as { __vue_app__: { config: { globalProperties: { $router: { push: (to: string) => Promise<unknown> } } } } })
      .__vue_app__.config.globalProperties.$router.push('/members-only').catch(() => {}))
    await page.waitForSelector('[data-access="root"]', { timeout: 15_000 })
    expect(new URL(page.url()).pathname).toBe('/members-only')
    expect(await page.textContent('[data-access="account"]')).toContain('ada@example.com')
    expect(await page.$('[data-members-only]')).toBeNull()
    // A hydration mismatch names its node in a warning (`debug.hydration` above).
    expect(errors, `browser log: ${JSON.stringify(frames.filter(line => !line.startsWith('→') && !line.startsWith('←')), null, 1)}`).toEqual([])
    await page.close()
  })
})

describe('a sensitive action in a browser', { timeout: 90_000 }, () => {
  it('asks in the dialog <AppShell> brings, loaded when the action needs it', async () => {
    const page = await createPage()
    const { errors } = collectBrowserErrors(page)
    await signInAs(page, 'member')
    await page.goto(url('/sensitive'), { waitUntil: 'hydration' })
    await page.waitForLoadState('networkidle')
    const loaded: string[] = []
    page.on('request', request => loaded.push(new URL(request.url()).pathname))
    expect(await page.locator('dialog[data-reauthenticate="dialog"]').count()).toBe(0)
    await page.click('[data-sensitive]')
    await page.waitForSelector('dialog[data-reauthenticate="dialog"][open]', { timeout: 15_000 })
    expect(await page.locator('dialog[data-reauthenticate="dialog"]').count()).toBe(1)
    expect(loaded.some(path => path.startsWith('/_nuxt/')), 'its code came with the first click').toBe(true)
    await page.click('[data-reauthenticate="cancel"]')
    await page.waitForSelector('dialog[data-reauthenticate="dialog"]', { state: 'detached' })
    expect(await page.evaluate(() => document.activeElement?.hasAttribute('data-sensitive'))).toBe(true)
    expect(errors).toEqual([])
    await page.close()
  })
})

describe('templates/starter, a page while the backend fails', { timeout: 60_000 }, () => {
  it('opens from its own "Try again" once the backend answers', async () => {
    const page = await createPage()
    try {
      await signInAs(page, 'outage')
      await page.goto(url('/members-only'), { waitUntil: 'hydration' })
      await signInAs(page, 'admin')
      await page.click('[data-unavailable="retry"]')
      await page.waitForSelector('[data-members-only]', { timeout: 15_000 })
      expect(new URL(page.url()).pathname).toBe('/members-only')
    }
    finally {
      await page.close()
    }
  })
})

/**
 * The starter's own public pages, and every module page a signed-out visitor
 * reaches, at each step that changes its markup, for the axe smoke below. A
 * pull request that adds a module page adds its line here: where it is, how to get to the step, and what
 * shows once it is there.
 */
const AXE_STEPS: Array<{ name: string, path: string, ready: string, as?: Parameters<typeof signInAs>[1], act?: (page: Page) => Promise<void> }> = [
  { name: '/', path: '/', ready: '[data-pricing="plan"]' },
  { name: '/blog', path: '/blog', ready: 'article' },
  { name: '/blog, a post', path: '/blog/first-post', ready: '.prose pre' },
  { name: '/login, choosing a way in', path: '/login', ready: '[data-auth="step-choose"]' },
  {
    name: '/login, asking for a code',
    path: '/login',
    ready: '[data-auth="step-request-code"]',
    act: page => page.click('[data-auth="otp-start"]'),
  },
  {
    name: '/login, entering the code',
    path: '/login',
    ready: '[data-auth="step-verify-code"]',
    act: async (page) => {
      await page.click('[data-auth="otp-start"]')
      await page.fill('[data-auth="input-email"]', 'ada@example.com')
      await page.click('[data-auth="submit"]')
    },
  },
  { name: '/pricing', path: '/pricing', ready: '[data-pricing="plan"]' },
  // The header of a signed-in person: the workspace switcher and the account menu.
  { name: '/app, signed in', path: '/app', ready: '[data-shell="switcher-button"]', as: 'member' },
  // The page guard's 403, signed in: <AccessDenied> in the module's error page.
  { name: '/members-only, refused', path: '/members-only', ready: '[data-access="switch-account"]', as: 'member' },
  // The page guard's 503, while the backend fails.
  { name: '/members-only, unavailable', path: '/members-only', ready: '[data-unavailable="retry"]', as: 'outage' },
]

describe('templates/starter, checked by axe-core (WCAG 2.2 A and AA)', { timeout: 90_000 }, () => {
  const runs = AXE_STEPS.flatMap(step => (['light', 'dark'] as const).map(scheme => ({ ...step, scheme })))

  it.each(runs)('$name, $scheme', async ({ path, ready, as, act, scheme }) => {
    const page = await createPage()
    try {
      if (as) await signInAs(page, as)
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await page.goto(url(path), { waitUntil: 'hydration' })
      await act?.(page)
      await page.waitForSelector(ready, { timeout: 15_000 })
      expect(await axeViolations(page)).toEqual([])
    }
    finally {
      await page.close()
    }
  })
})

/** Every rule a page's HTML brings: its inline styles and the stylesheets it links. */
async function pageCss(path: string): Promise<string> {
  const html = await (await fetch(path)).text()
  const publicDir = join(useTestContext().nuxt!.options.nitro.output!.dir!, 'public')
  const inline = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(match => match[1]!)
  const linked = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"/g)].map(match => join(publicDir, match[1]!)).filter(existsSync).map(file => readFileSync(file, 'utf8'))
  return [...inline, ...linked].join('\n')
}

// Each component loads its own stylesheet (`<style src>`), so its rules
// travel in its chunk: a page carries the tokens, the shared rules and what
// it renders, and a client-side navigation brings the next page's rules
// before its markup shows.
describe('templates/starter, the package CSS per page', { timeout: 90_000 }, () => {
  it('sends the sign-in page the tokens and the form\'s rules, and none of the pricing table\'s', async () => {
    const login = await pageCss('/login')
    expect(login).toContain('--bk-accent')
    expect(login).toMatch(/\[data-auth=["']?form["']?\]/)
    expect(login).not.toMatch(/\[data-pricing=["']?plan["']?\]/)
    expect(await pageCss('/pricing')).toMatch(/\[data-pricing=["']?plan["']?\]/)
  })

  it('styles the plan cards the moment a client-side navigation puts them in the page', async () => {
    const page = await createPage()
    try {
      await page.goto(url('/login'), { waitUntil: 'hydration' })
      expect(await page.evaluate(() => [...document.styleSheets].some(sheet => [...sheet.cssRules].some(rule => rule.cssText.includes('data-pricing="plan"'))))).toBe(false)
      // Read the card's padding in the same task that inserts it, before any paint.
      await page.evaluate(() => {
        const seen = window as unknown as { firstCard?: string }
        new MutationObserver((_, observer) => {
          const card = document.querySelector('[data-pricing="plan"]')
          if (!card) return
          seen.firstCard = getComputedStyle(card).paddingTop
          observer.disconnect()
        }).observe(document.body, { childList: true, subtree: true })
        const app = (document.querySelector('#__nuxt') as unknown as { __vue_app__: { config: { globalProperties: { $router: { push: (to: string) => Promise<unknown> } } } } }).__vue_app__
        void app.config.globalProperties.$router.push('/pricing')
      })
      await page.waitForFunction(() => (window as unknown as { firstCard?: string }).firstCard !== undefined, undefined, { timeout: 15_000 })
      const settled = await page.$eval('[data-pricing="plan"]', card => getComputedStyle(card).paddingTop)
      expect(settled).not.toBe('0px')
      expect(await page.evaluate(() => (window as unknown as { firstCard?: string }).firstCard)).toBe(settled)
    }
    finally {
      await page.close()
    }
  })
})
