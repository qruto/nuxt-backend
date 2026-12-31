import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { registryText } from '../../scripts/pages-registry.mjs'
import { DEFAULT_PAGE_PATHS } from '../../src/runtime/core/composables/use-page-path'
import { BACKEND_PAGE_DEFS, collectExistingPagePaths, normalizePagePath, pagePathShape, pageRouteRules, privatePagePaths, resolvePagePath, resolvedBackendPages } from '../../src/pages'

describe('resolvePagePath', () => {
  it('returns default paths when nothing is configured', () => {
    expect(resolvePagePath(undefined, 'login')).toBe('/login')
    expect(resolvePagePath({}, 'pricing')).toBe('/pricing')
    expect(resolvePagePath({}, 'acceptInvitation')).toBe('/accept-invitation')
  })

  it('honors custom paths, normalized', () => {
    expect(resolvePagePath({ login: '/sign-in' }, 'login')).toBe('/sign-in')
    expect(resolvePagePath({ settings: 'account/' }, 'settings')).toBe('/account')
  })

  it('keeps the default path for a blank one: a page is always mounted', () => {
    expect(resolvePagePath({ pricing: '  ' }, 'pricing')).toBe('/pricing')
  })
})

describe('resolvedBackendPages', () => {
  it('maps every page key to its path', () => {
    const resolved = resolvedBackendPages({ login: '/sign-in' })
    expect(resolved).toEqual({
      login: '/sign-in',
      pricing: '/pricing',
      settings: '/settings',
      profile: '/profile',
      security: '/security',
      acceptInvitation: '/accept-invitation',
      join: '/join',
      connect: '/connect',
      connectedApps: '/connected-apps',
      admin: '/admin',
      invite: '/invite',
      waitlist: '/waitlist',
      keepAccount: '/account/keep',
      unsubscribe: '/unsubscribe',
      welcome: '/welcome',
      report: '/report',
      gifts: '/gifts',
      cancel: '/cancel',
      referral: '/r/:code',
      privacy: '/legal/privacy',
      terms: '/legal/terms',
      subprocessors: '/legal/subprocessors',
      accessibility: '/legal/accessibility',
    })
    expect(Object.keys(resolved)).toHaveLength(BACKEND_PAGE_DEFS.length)
  })
})

describe('privatePagePaths', () => {
  it('lists the pages behind the auth middleware, at their paths', () => {
    expect(privatePagePaths(undefined).sort()).toEqual(['/accept-invitation', '/admin', '/connect', '/connected-apps', '/gifts', '/profile', '/security', '/settings', '/welcome'])
    expect(privatePagePaths({ profile: '/me/' })).toContain('/me')
  })

  it('never lists the public pages', () => {
    expect(privatePagePaths({ login: '/sign-in', pricing: '/plans' })).not.toEqual(expect.arrayContaining(['/sign-in', '/plans']))
  })
})

describe('pageRouteRules', () => {
  it('prerenders no page', () => {
    for (const def of BACKEND_PAGE_DEFS) expect(pageRouteRules(def), def.key).toMatchObject({ prerender: false })
  })

  it('keeps a private page out of indexes, sitemaps and every cache', () => {
    expect(pageRouteRules({ auth: true })).toStrictEqual({
      prerender: false,
      cache: false,
      swr: false,
      isr: false,
      robots: false,
      sitemap: false,
      headers: { 'cache-control': 'private, no-store' },
    })
  })

  it('leaves a public page cacheable and indexable', () => {
    expect(pageRouteRules({ auth: false })).toStrictEqual({ prerender: false })
  })

  it('keeps a public page that reads a token from its link out of indexes alone', () => {
    expect(pageRouteRules({ auth: false, noindex: true })).toStrictEqual({ prerender: false, robots: false })
    expect(pageRouteRules(BACKEND_PAGE_DEFS.find(def => def.key === 'login')!)).toStrictEqual({ prerender: false, robots: false })
  })

  it('keeps a public page whose address carries a secret it acts on out of indexes and caches too', () => {
    expect(pageRouteRules({ auth: false, noindex: true, uncached: true })).toStrictEqual(pageRouteRules({ auth: true }))
    const keep = BACKEND_PAGE_DEFS.find(def => def.key === 'keepAccount')
    expect(keep).toMatchObject({ auth: false, noindex: true, uncached: true })
    // It is public, so the page guard never sends a signed-out visitor away from it.
    expect(privatePagePaths(undefined)).not.toContain('/account/keep')
  })

  it('lets no other site show the page that grants access inside its own', () => {
    const connect = BACKEND_PAGE_DEFS.find(def => def.key === 'connect')!
    expect(connect).toMatchObject({ auth: true, unframed: true })
    const rules = pageRouteRules(connect)
    expect(rules).toStrictEqual({ ...pageRouteRules({ auth: true }), headers: { 'cache-control': 'private, no-store', 'x-frame-options': 'DENY' } })
    // The rest leave that to the app.
    expect(BACKEND_PAGE_DEFS.filter(def => def.unframed).map(def => def.key)).toEqual(['connect'])
  })

  it('asks the frame for the robots tag exactly where the page says noindex', () => {
    // The route rule and the page's own meta tag are two halves of one decision.
    for (const def of BACKEND_PAGE_DEFS) {
      const source = readFileSync(fileURLToPath(new URL(`../../src/runtime/pages/${def.file}.vue`, import.meta.url)), 'utf8')
      expect(/<PageFrame[^>]*\snoindex[\s>]/.test(source), def.key).toBe(Boolean(def.noindex))
    }
  })

  it('hides the admin console: a refused person gets the 404 of a page that does not exist', () => {
    expect(BACKEND_PAGE_DEFS.find(def => def.key === 'admin')!.access).toEqual({ admin: true, hidden: true })
  })
})

describe('the page registry', () => {
  it('lists every page file (pnpm generate)', () => {
    expect(readFileSync(fileURLToPath(new URL('../../src/pages/registry.ts', import.meta.url)), 'utf8')).toBe(registryText())
  })

  it('gives each page a key, a component and an absolute default path', () => {
    const keys = BACKEND_PAGE_DEFS.map(def => def.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const def of BACKEND_PAGE_DEFS) {
      expect(def.defaultPath, def.key).toMatch(/^\/[a-z0-9/:-]+$/)
      expect(existsSync(fileURLToPath(new URL(`../../src/runtime/pages/${def.file}.vue`, import.meta.url))), def.file).toBe(true)
    }
  })

  it('gives the runtime the same default paths (usePagePath, without published ones)', () => {
    expect(DEFAULT_PAGE_PATHS).toEqual(Object.fromEntries(BACKEND_PAGE_DEFS.map(def => [def.key, def.defaultPath])))
  })
})

describe('collectExistingPagePaths', () => {
  it('collects absolute paths with trailing slashes normalized', () => {
    const paths = collectExistingPagePaths([
      { path: '/login/' },
      { path: '/pricing' },
    ])
    expect(paths.has('/login')).toBe(true)
    expect(paths.has('/pricing')).toBe(true)
  })

  it('joins relative child paths onto their parents', () => {
    const paths = collectExistingPagePaths([
      {
        path: '/settings',
        children: [
          { path: 'billing' },
          { path: '/settings/security' },
        ],
      },
    ])
    expect(paths.has('/settings')).toBe(true)
    expect(paths.has('/settings/billing')).toBe(true)
    expect(paths.has('/settings/security')).toBe(true)
  })

  // Nuxt writes `app/pages/r/[code].vue` as `/r/:code()`: the same page as the referral page's `/r/:code`.
  it('reads a page file with a parameter as the path it replaces', () => {
    const paths = collectExistingPagePaths([{ path: '/r/:code()' }, { path: '/gifts' }])
    expect(paths.has(pagePathShape('/r/:code'))).toBe(true)
    expect(paths.has(pagePathShape('/gifts'))).toBe(true)
  })
})

describe('pagePathShape', () => {
  it('writes every plain parameter alike, whatever its name and however Nuxt spelled it', () => {
    const referral = pagePathShape('/r/:code')
    // [code].vue, a parameter of another name, a trailing slash.
    for (const path of ['/r/:code()', '/r/:id', '/r/:id()', '/r/:code/']) {
      expect(pagePathShape(path), path).toBe(referral)
    }
  })

  // [[code]].vue and [...slug].vue answer more addresses than /r/:code, which the router ranks above them: both pages stay.
  it('keeps an optional, repeatable or catch-all parameter apart from a plain one', () => {
    const referral = pagePathShape('/r/:code')
    for (const path of ['/r/:code?', '/r/:code()?', '/r/:slug(.*)*', '/r/:code+', '/r/:code*']) {
      expect(pagePathShape(path), path).not.toBe(referral)
    }
    // Two of the same kind are still one shape, whatever their names.
    expect(pagePathShape('/r/:slug(.*)*')).toBe(pagePathShape('/r/:path(.*)*'))
    expect(pagePathShape('/r/:code?')).toBe(pagePathShape('/r/:id()?'))
  })

  it('keeps what tells two paths apart: static segments, their count, and a parameter\'s own pattern', () => {
    const referral = pagePathShape('/r/:code')
    for (const path of ['/r', '/r/code', '/r/:code/claim', '/:slug(.*)*', '/R/:code', '/r/:id(\\d+)']) {
      expect(pagePathShape(path), path).not.toBe(referral)
    }
    expect(pagePathShape('/login/')).toBe('/login')
    // A partial segment keeps its name; only the empty pattern goes.
    expect(pagePathShape('/posts/:id()-draft')).toBe('/posts/:id-draft')
  })
})

describe('normalizePagePath', () => {
  it('adds leading slashes and strips trailing ones', () => {
    expect(normalizePagePath('login')).toBe('/login')
    expect(normalizePagePath('/login/')).toBe('/login')
    expect(normalizePagePath('/')).toBe('/')
  })
})
