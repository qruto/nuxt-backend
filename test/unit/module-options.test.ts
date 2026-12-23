import { describe, expect, it } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import { assertModuleOptions, readModuleOptions, settleModuleOptions } from '../../src/nuxt/options'
import { pagesOf, pagesOptionProblems, privatePagePaths, publishedBackendPages, resolveAuthPath, resolvedBackendPages, resolvePagePath } from '../../src/pages'

// A `pages` value that is neither a path nor `false`: `doctor` and the page
// helpers read it without crashing, and the module refuses it, naming each
// one and linking the Module options section on the page keys.

const PAGE_KEYS = 'https://nuxt-backend.dev/docs/reference/configuration/module-options#page-keys'

/** The error `assertModuleOptions` throws for these options. */
function refusal(options: unknown): Error {
  try {
    assertModuleOptions(options)
  }
  catch (error) {
    return error as Error
  }
  throw new Error(`accepted ${JSON.stringify(options)}`)
}

describe('the page helpers on a value that is no path', () => {
  it('read only a string as a path, so a leftover value is the default and never a crash', () => {
    for (const value of [false, true, null, 0, {}, ['/me']]) {
      expect(resolvePagePath({ profile: value } as never, 'profile'), String(value)).toBe('/profile')
    }
  })

  it('read a whole `pages` value that is not an object as no option', () => {
    for (const pages of [false, true, '/pages', 0]) {
      expect(resolvedBackendPages(pages as never), String(pages)).toEqual(resolvedBackendPages(undefined))
      expect(privatePagePaths(pages as never), String(pages)).toEqual(privatePagePaths(undefined))
    }
  })
})

describe('the pages of an app without billing', () => {
  it('leave out what billing sells, wherever the option moved it, and keep the rest', () => {
    const published = publishedBackendPages(pagesOf({ pricing: '/plans', settings: '/account' }, { billing: false }))
    expect(published).toMatchObject({ pricing: false, gifts: false, referral: false, settings: '/account', login: '/login' })
  })

  it('are all there once the app has billing, but for those it turned off', () => {
    const published = publishedBackendPages(pagesOf({ pricing: '/plans', gifts: false }, { billing: true }))
    expect(published).toMatchObject({ pricing: '/plans', gifts: false, referral: '/r/:code' })
  })
})

describe('pagesOptionProblems', () => {
  it('has nothing to say about paths, or about no option', () => {
    expect(pagesOptionProblems(undefined)).toEqual([])
    expect(pagesOptionProblems({})).toEqual([])
    expect(pagesOptionProblems({ login: '/sign-in', profile: 'me/', pricing: '  ' })).toEqual([])
  })

  it('takes `false`, which turns a page off', () => {
    expect(pagesOptionProblems({ pricing: false, admin: false })).toEqual([])
  })

  it('names each page key whose value is neither a path nor `false`', () => {
    const problems = pagesOptionProblems({ login: '/sign-in', profile: false, security: true, settings: null })
    expect(problems).toHaveLength(2)
    expect(problems[0]).toMatch(/^`backend\.pages\.security` is `true`\. Give it a path to move the page, `false` to turn it off, or leave it out; to replace the page, put an app page at its path \(`\/security` by default\)\.$/)
    expect(problems[1]).toContain('`backend.pages.settings` is `null`.')
  })

  it('names a whole `pages` value that is not an object of paths', () => {
    for (const [pages, shown] of [[false, '`false`'], [true, '`true`'], ['/x', '`"/x"`'], [['/x'], '`["/x"]`'], [null, '`null`']] as const) {
      expect(pagesOptionProblems(pages), shown).toEqual([`\`backend.pages\` is ${shown}. It takes a path or \`false\` per page key: to replace a page, put an app page at its path.`])
    }
  })
})

describe('the auth route, a page key', () => {
  it('is `pages.auth`, `/api/auth` by default, read as the proxy mounts it', () => {
    expect(resolveAuthPath(undefined)).toBe('/api/auth')
    expect(resolveAuthPath({ auth: ' auth// ' })).toBe('/auth')
    expect(publishedBackendPages({ auth: '/session' }).auth).toBe('/session')
    expect(publishedBackendPages(undefined).auth).toBe('/api/auth')
  })

  it('takes a path only: auth is always on', () => {
    expect(pagesOptionProblems({ auth: '/session' })).toEqual([])
    for (const value of [false, true, null]) {
      expect(pagesOptionProblems({ auth: value }), String(value)).toEqual([`\`backend.pages.auth\` is \`${JSON.stringify(value)}\`. It takes the auth route's path (\`/api/auth\` by default), never \`false\`: auth is always on.`])
    }
  })
})

describe('a removed option', () => {
  it('stops the build, naming what replaces it', () => {
    for (const [options, replacement] of [
      [{ auth: 'convex-auth' }, /`backend\.auth` was removed in 0\.7\.0\. Use nothing: Better Auth is the package's one auth/],
      [{ auth: 'better-auth' }, /`backend\.auth` was removed in 0\.7\.0/],
      [{ authRoute: '/auth' }, /`backend\.authRoute` was removed in 0\.7\.0\. Use `backend\.pages\.auth`/],
      [{ siteUrl: 'https://x.convex.site' }, /`backend\.siteUrl` was removed in 0\.2\.0\. Use the origin derived from `url`\. A custom domain sets NUXT_PUBLIC_BACKEND_SITE_URL/],
      [{ autoEnv: true }, /`backend\.autoEnv` was removed in 0\.2\.0/],
      [{ scaffold: true }, /`backend\.scaffold` was removed in 0\.2\.0\. Use `npx nuxt-backend init`/],
      [{ mcp: true }, /`backend\.mcp` was removed in 0\.2\.0\. Use nothing yet/],
      [{ loginPath: '/in' }, /`backend\.loginPath` was removed in 0\.2\.0\. Use `backend\.pages\.login`/],
    ] as const) {
      const error = refusal(options)
      expect(error.name).toBe('BackendOptionsError')
      expect(error.message, JSON.stringify(options)).toMatch(replacement)
      expect(error.message).toContain('https://nuxt-backend.dev/docs/reference/configuration/module-options#removed-options')
    }
  })
})

describe('readModuleOptions', () => {
  const nuxtWith = (options: Record<string, unknown>) => ({ options }) as unknown as Nuxt

  it('reads the inline options over the backend key, as Nuxt merges them, with the defaults', () => {
    const options = readModuleOptions(nuxtWith({
      backend: { css: false, pages: { login: '/sign-in', pricing: false } },
      modules: ['@nuxtjs/i18n', ['nuxt-backend', { pages: { login: '/in', auth: '/session' } }]],
    }))
    expect(options).toEqual({ css: false, devtools: true, pages: { login: '/in', auth: '/session', pricing: false } })
  })

  it('reads once per Nuxt instance, so the dependency phase and setup see one object', () => {
    const nuxt = nuxtWith({ backend: { css: false } })
    expect(readModuleOptions(nuxt)).toBe(readModuleOptions(nuxt))
  })

  it('refuses an inline option the backend key would not show', () => {
    expect(() => readModuleOptions(nuxtWith({ modules: [['nuxt-backend', { authRoute: '/auth' }]] }))).toThrow(/backend\.authRoute` was removed/)
  })
})

describe('settleModuleOptions', () => {
  const nuxtWith = (options: Record<string, unknown>) => ({ options }) as unknown as Nuxt

  it('runs setup on the options Nuxt hands it: an installModule call\'s, which the nuxt.config read never sees', () => {
    const nuxt = nuxtWith({ modules: [] })
    expect(readModuleOptions(nuxt)).toEqual({ devtools: true })
    const settled = settleModuleOptions(nuxt, { css: false, pages: { login: '/in' } })
    expect(settled).toEqual({ devtools: true, css: false, pages: { login: '/in' } })
    // Every later reader gets the same object.
    expect(readModuleOptions(nuxt)).toBe(settled)
  })

  it('checks them too', () => {
    expect(() => settleModuleOptions(nuxtWith({}), { authRoute: '/auth' } as never)).toThrow(/backend\.authRoute` was removed/)
  })
})

describe('assertModuleOptions', () => {
  it('passes the options it takes, and a module turned off', () => {
    expect(() => assertModuleOptions({ pages: { login: '/sign-in', auth: '/api/auth' }, devtools: false })).not.toThrow()
    expect(() => assertModuleOptions({})).not.toThrow()
    expect(() => assertModuleOptions(undefined)).not.toThrow()
    expect(() => assertModuleOptions(false)).not.toThrow()
  })

  it('takes `css` and a page turned off', () => {
    expect(() => assertModuleOptions({ css: false, pages: { pricing: false } })).not.toThrow()
    expect(() => assertModuleOptions({ css: true })).not.toThrow()
  })

  it('refuses the whole `pages` option turned off, in a named error that links the page keys', () => {
    const error = refusal({ pages: false })
    expect(error.name).toBe('BackendOptionsError')
    expect(error.message).toBe([
      'nuxt-backend: `backend.pages` takes a path or `false` per page key:',
      '  - `backend.pages` is `false`. It takes a path or `false` per page key: to replace a page, put an app page at its path.',
      `See ${PAGE_KEYS}`,
    ].join('\n'))
  })

  it('names every page value that is no path at once', () => {
    const { message } = refusal({ pages: { profile: true, pricing: true } })
    expect(message.split('\n').filter(line => line.startsWith('  - '))).toEqual([
      // In the order the pages are registered.
      expect.stringContaining('`backend.pages.pricing` is `true`.'),
      expect.stringContaining('`backend.pages.profile` is `true`.'),
    ])
    expect(message.endsWith(`See ${PAGE_KEYS}`)).toBe(true)
  })
})

// The sign-in page sends everyone without a usable `?redirect=` to
// `redirects.afterSignIn`: a value off this site would send them off it.
describe('redirects.afterSignIn', () => {
  it('takes a path of this site', () => {
    for (const afterSignIn of ['/', '/app', '/app?tab=1#top', undefined]) {
      expect(() => assertModuleOptions({ redirects: { afterSignIn } }), String(afterSignIn)).not.toThrow()
    }
    expect(() => assertModuleOptions({ redirects: {} })).not.toThrow()
  })

  it.each([
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    '/.//evil.example',
    'javascript:alert(1)',
    'app',
    '/app\nSet-Cookie: x',
    '',
  ])('refuses %j at setup, naming the option', (afterSignIn) => {
    const error = refusal({ redirects: { afterSignIn } })
    expect(error.name).toBe('BackendOptionsError')
    expect(error.message).toContain('`backend.redirects.afterSignIn`')
    expect(error.message).toContain('a path of this site')
  })

  it('refuses a redirects value that is not an object, a path included', () => {
    expect(refusal({ redirects: 'https://evil.example' }).message).toContain('`backend.redirects` is')
    expect(refusal({ redirects: '/app' }).message).toContain('`backend.redirects` is')
  })
})

describe('the installable option', () => {
  it('takes the shapes it documents, and false', () => {
    expect(() => assertModuleOptions({ installable: false })).not.toThrow()
    expect(() => assertModuleOptions({ installable: { themeColor: { light: '#ffb900', dark: 'oklch(0.3 0.1 270)' }, backgroundColor: 'white', icons: { 192: '/brand/app-192.png', 512: '/brand/app-512.png' }, maskable: true } })).not.toThrow()
    expect(() => assertModuleOptions({ installable: { id: '/?app', lang: 'pt-BR', orientation: 'portrait-primary' } })).not.toThrow()
    expect(() => assertModuleOptions({ installable: { browserBanner: false } })).not.toThrow()
  })

  it('stops the build on a colour, a path or a pair it cannot make a manifest from', () => {
    const refusal = (installable: unknown) => {
      try {
        assertModuleOptions({ installable })
        return ''
      }
      catch (error) {
        return (error as Error).message
      }
    }
    expect(refusal({ themeColor: 'not a colour;' })).toContain('`installable.themeColor`')
    expect(refusal({ icons: { 192: 'https://cdn.example/icon.png', 512: '/icon-512.png' } })).toContain('`installable.icons[192]`')
    expect(refusal({ icons: { 192: '/icon-192.png' } })).toContain('no 512 px icon')
    expect(refusal({ maskable: { 192: '//cdn.example/m.png', 512: '/m-512.png' } })).toContain('`installable.maskable[192]`')
    expect(refusal({ icons: { 192: '/../secret.png', 512: '/icon-512.png' } })).toContain('`installable.icons[192]`')
    expect(refusal('yes')).toContain('takes an object of options')
    expect(refusal({ id: 'https://other.example/' })).toContain('`installable.id`')
    expect(refusal({ id: '//other.example' })).toContain('`installable.id`')
    expect(refusal({ lang: 'not a tag' })).toContain('`installable.lang`')
    expect(refusal({ orientation: 'sideways' })).toContain('`installable.orientation`')
    expect(refusal({ browserBanner: 'off' })).toContain('`installable.browserBanner`')
  })
})
