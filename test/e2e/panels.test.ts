import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, createPage, fetch, setup, url } from '@nuxt/test-utils/e2e'
import type { NuxtConfig } from '@nuxt/schema'
import type { BackendAppConfigInput } from '../../src/runtime/config'
import { axeViolations } from './helpers/axe'
import { browserOptions } from './helpers/browser'
import { startConvexStub } from './helpers/convex-stub'
import { prepareExampleApp } from './helpers/example-app'

// Full production build + serve of `templates/panels`, the tutorial's app,
// against a stub deployment, the way starter.test.ts builds the starter: the
// strips page behind sign-in, the public page of a link that no longer
// works, the pricing page with Panels' credit packs, and every page a
// signed-out visitor reaches checked with axe-core in both color schemes.

const rootDir = fileURLToPath(new URL('../../templates/panels', import.meta.url))
const repoDir = fileURLToPath(new URL('../..', import.meta.url))

process.env.NUXT_TELEMETRY_DISABLED ||= '1'

/** The pricing copy: the Studio plan and the 100-credit pack. */
const CATALOG: BackendAppConfigInput = {
  billing: {
    plans: [{ key: 'studio', blurb: 'Your strips start first', highlight: true }],
    packs: [{ key: 'credits100' }],
  },
}

/** Canned `backend:getPricing`: Studio by the month, and the pack. */
const PRICING = {
  plans: [{
    key: 'studio',
    name: 'Studio',
    description: null,
    retired: false,
    features: ['Your strips start drawing first'],
    prices: { month: { productId: 'prod_studio', amount: 1200, currency: 'usd', monthly: 1200, credits: { meter: 'credits', units: 400, rollover: false } } },
  }],
  packs: [{ key: 'credits100', productId: 'prod_credits100', name: '100 credits', description: null, amount: 500, currency: 'usd', credits: { meter: 'credits', units: 100, rollover: true }, isBestValue: false }],
}

/** Canned `strips:shared`: a finished strip, its pictures left out. */
const SHARED = { id: 'kd7strip', idea: 'A cat learns to surf', mine: false, panels: [{ caption: 'The first wave', url: null }] }

const stub = await startConvexStub({
  handlers: {
    'backend:getPricing': () => PRICING,
    'backend:getCredits': () => null,
    // Any other token opens nothing: revoked, rotated or never made.
    'strips:shared': ({ token }: { token: string }) => token === 'a-secret-token' ? SHARED : null,
  },
})
const app = prepareExampleApp(rootDir)
afterAll(async () => {
  await stub.close()
  app.cleanup()
})

const gitStatus = () => execFileSync('git', ['status', '--porcelain', '--', 'templates/panels'], { cwd: repoDir, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean)
const statusBeforeBuild = gitStatus()

await setup({
  rootDir,
  server: true,
  browser: true,
  browserOptions,
  setupTimeout: 600_000,
  nuxtConfig: {
    telemetry: false,
    backend: { url: stub.url, devtools: false },
    convex: { siteUrl: stub.url },
    appConfig: { backend: CATALOG } as unknown as NuxtConfig['appConfig'],
  },
})

describe('templates/panels (production build)', { timeout: 60_000 }, () => {
  it('sends a signed-out visitor from the strips to sign in, with the way back', async () => {
    for (const path of ['/strips', '/strips/kd7a', '/notifications']) {
      const response = await fetch(path, { redirect: 'manual' })
      expect(response.status, path).toBe(302)
      const target = new URL(response.headers.get('location')!, url('/'))
      expect(target.pathname).toBe('/login')
      expect(target.searchParams.get('redirect')).toBe(path)
    }
  })

  it('leaves the auth server alone on the pages a visitor reads signed out', async () => {
    // Each request is a function call on the app's plan, and the first loads the auth client.
    const page = await createPage()
    const asked: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('/api/auth/')) asked.push(new URL(request.url()).pathname)
    })
    try {
      for (const path of ['/', '/pricing', '/s/a-secret-token']) await page.goto(url(path), { waitUntil: 'networkidle' })
      expect(asked).toEqual([])
    }
    finally {
      await page.close()
    }
  })

  it('says a share link that opens nothing no longer works, and keeps the page out of search', async () => {
    const html = await $fetch<string>('/s/not-a-token')
    expect(html).toContain('This link no longer works. Ask the author for a new one.')
    expect(html).toContain('<meta name="robots" content="noindex">')
    expect(html).toContain('<meta name="referrer" content="no-referrer">')
    // Read on the server, over one HTTP query.
    expect(stub.calls).toContainEqual(expect.objectContaining({ path: 'strips:shared', args: { token: 'not-a-token' }, transport: 'http' }))
  })

  it('lets a signed-out reader report a shared strip, and keeps the link\'s token out of the report', async () => {
    const page = await createPage('/s/a-secret-token')
    try {
      const link = page.getByRole('link', { name: 'Report this strip' })
      const target = new URL((await link.getAttribute('href'))!, url('/'))
      expect(target.pathname).toBe('/report')
      expect(Object.fromEntries(target.searchParams)).toEqual({ table: 'strips', id: 'kd7strip', url: url('/strips/kd7strip') })
    }
    finally {
      await page.close()
    }
  })

  it('renders the pricing page with Panels\' plan and pack', async () => {
    const html = await $fetch<string>('/pricing')
    expect(html).toContain('data-pricing="plan"')
    expect(html).toContain('Studio')
    expect(html).toContain('100 credits')
  })

  it('renders the landing page, which links to the strips by name', async () => {
    const html = await $fetch<string>('/')
    expect(html).toContain('<h1>Panels</h1>')
    expect(html).toContain('href="/strips"')
  })

  it('hands what an AI assistant asks for on to the backend, and its answer back, with nothing of a browser\'s session', async () => {
    const challenge = `Bearer resource_metadata="${url('/.well-known/oauth-protected-resource/mcp')}"`
    stub.route('POST /mcp', () => ({ status: 401, headers: { 'WWW-Authenticate': challenge }, body: { error: 'invalid_token' } }))
    const before = stub.requests.length
    const response = await fetch('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'authorization': 'Bearer none', 'cookie': 'better-auth.session_token=xyz', 'mcp-method': 'server/discover' },
      // Markup in a program's text is no attack: nuxt-security's XSS check stays off this path.
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { note: '<script>alert(1)</script>' } }),
    })
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe(challenge)
    expect(await response.json()).toEqual({ error: 'invalid_token' })
    const handed = stub.requests.slice(before).find(request => request.url === '/mcp')!
    expect(handed.headers).toMatchObject({ 'authorization': 'Bearer none', 'mcp-method': 'server/discover' })
    expect(handed.headers.cookie).toBeUndefined()
  })

  it('describes its sign-in to an assistant at the addresses the standard names', async () => {
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server']) {
      stub.route(`GET ${path}`, () => ({ body: { from: path } }))
      const response = await fetch(path)
      expect(await response.json(), path).toEqual({ from: path })
      expect(response.headers.get('set-cookie'), path).toBeNull()
    }
  })

  it('asks for a sign-in before anyone allows an assistant, and no other site can frame the page', async () => {
    const request = '/connect?client_id=https%3A%2F%2Fclaude.ai%2Fclient.json&state=s1'
    const response = await fetch(request, { redirect: 'manual' })
    expect(response.status).toBe(302)
    const target = new URL(response.headers.get('location')!, url('/'))
    expect(target.pathname).toBe('/login')
    expect(target.searchParams.get('redirect')).toBe(request)
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    // The assistant's pop-up can still tell it the answer.
    expect(response.headers.get('cross-origin-opener-policy')).toBe('unsafe-none')
  })

  it('writes nothing into the template', () => {
    expect(gitStatus()).toEqual(statusBeforeBuild)
  })
})

/** Every page a signed-out visitor reaches, and what shows once it is there. */
const AXE_STEPS = [
  { name: '/', path: '/', ready: 'h1' },
  { name: '/s/[token], a link that no longer works', path: '/s/not-a-token', ready: 'text=This link no longer works' },
  { name: '/s/[token], a shared strip', path: '/s/a-secret-token', ready: 'text=Report this strip' },
  { name: '/pricing', path: '/pricing', ready: '[data-pricing="plan"]' },
  { name: '/login', path: '/login', ready: '[data-auth="step-choose"]' },
]

describe('templates/panels, checked by axe-core (WCAG 2.2 A and AA)', { timeout: 90_000 }, () => {
  const runs = AXE_STEPS.flatMap(step => (['light', 'dark'] as const).map(scheme => ({ ...step, scheme })))

  it.each(runs)('$name, $scheme', async ({ path, ready, scheme }) => {
    const page = await createPage()
    try {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await page.goto(url(path), { waitUntil: 'hydration' })
      await page.waitForSelector(ready, { timeout: 15_000 })
      expect(await axeViolations(page)).toEqual([])
    }
    finally {
      await page.close()
    }
  })
})
