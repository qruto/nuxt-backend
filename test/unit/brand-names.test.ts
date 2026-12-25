import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import type { Nuxt } from '@nuxt/schema'
import { describe, expect, it } from 'vitest'
import { hideBaseBrandNames } from '../../src/nuxt/registry'

// The filter that keeps the base module's brand-named surface out of an app,
// driven the way Nuxt drives it: one `afterEach` listener, called with each
// hook's name and the arguments every handler already added to. The
// registration suite (test/module/registration.test.ts) runs it against a real
// Nuxt; this one reaches the shapes a real boot does not produce.

/** The base module's package directory, `/`-separated like kit's registrations. */
const baseRoot = dirname(createRequire(import.meta.url).resolve('nuxt-convex-module/package.json')).replaceAll('\\', '/')
const base = (file: string) => `${baseRoot}/dist/runtime/${file}`

type Listener = (event: { name: string, args: unknown[] }) => void

/** The `afterEach` listener `hideBaseBrandNames` installs. */
function installFilter(own?: readonly string[]): Listener {
  let listener: Listener | undefined
  hideBaseBrandNames({ hooks: { afterEach: (fn: Listener) => {
    listener = fn
  } } } as unknown as Nuxt, own)
  return listener!
}

describe('hideBaseBrandNames', () => {
  it('hides the Convex Auth surface', () => {
    const imports = [{ name: 'provideConvexAuth', from: base('convex-auth/vue/index.js') }]
    installFilter()({ name: 'imports:extend', args: [imports] })
    expect(imports).toStrictEqual([])
  })

  it('hides every brand-named component of the base module, Clerk and Auth0 providers included', () => {
    const components = [
      { pascalName: 'ConvexImage', filePath: base('vue/components/convex-image.js') },
      { pascalName: 'ConvexProviderWithClerk', filePath: base('clerk/vue/index.js') },
      { pascalName: 'ConvexProviderWithAuth0', filePath: base('auth0/vue/index.js') },
      { pascalName: 'CheckoutLink', filePath: base('polar/vue/components.js') },
      { pascalName: 'CustomerPortalLink', filePath: base('polar/vue/components.js') },
      { pascalName: 'Authenticated', filePath: base('vue/auth/helpers.js') },
      { pascalName: 'StorageImage', filePath: base('vue/components/convex-image.js') },
    ]
    installFilter()({ name: 'components:extend', args: [components] })
    expect(components.map(component => component.pascalName)).toStrictEqual(['Authenticated', 'StorageImage'])
  })

  it('touches only the base module\'s package, not a file that sits under a directory of the same name', () => {
    const elsewhere = '/app/vendor/nuxt-convex-module'
    const components = [
      { pascalName: 'ConvexWidget', filePath: `${elsewhere}/convex-widget.vue` },
      // An app's own component under the base module's old name.
      { pascalName: 'ConvexImage', filePath: '/app/components/ConvexImage.vue' },
    ]
    const imports = [{ name: 'useConvexWidget', from: `${elsewhere}/use-widget.ts` }, { name: 'useConvex', from: base('vue/client.js') }]
    const filter = installFilter()
    filter({ name: 'components:extend', args: [components] })
    filter({ name: 'imports:extend', args: [imports] })
    expect(components.map(component => component.pascalName)).toStrictEqual(['ConvexWidget', 'ConvexImage'])
    expect(imports.map(entry => entry.name)).toStrictEqual(['useConvexWidget'])
  })

  it('hides the base module\'s composable under a name the package registers, and no one else\'s', () => {
    const imports = [
      { name: 'useRateLimit', from: '/package/dist/runtime/protection/composables/use-rate-limit' },
      { name: 'useRateLimit', from: base('rate-limiter/vue/index') },
      { name: 'useLimits', as: 'useRateLimit', from: base('rate-limiter/vue/index') },
      { name: 'isRateLimitError', from: base('rate-limiter/vue/index') },
      // An app's own composable of that name is the app's choice.
      { name: 'useRateLimit', from: '/app/composables/useRateLimit.ts' },
    ]
    installFilter(['useRateLimit'])({ name: 'imports:extend', args: [imports] })
    expect(imports.map(entry => entry.from)).toStrictEqual([
      '/package/dist/runtime/protection/composables/use-rate-limit',
      base('rate-limiter/vue/index'),
      '/app/composables/useRateLimit.ts',
    ])
    expect(imports[1]!.name).toBe('isRateLimitError')
  })

  it('leaves an argument of an unexpected shape alone instead of rejecting the hook', () => {
    const filter = installFilter()
    for (const [name, arg] of [
      ['imports:extend', undefined],
      ['imports:extend', { not: 'a list' }],
      ['components:extend', null],
      ['app:resolve', {}],
      ['app:resolve', { middleware: 'convex-auth' }],
      ['nitro:config', {}],
      ['nitro:config', { imports: false }],
      ['nitro:config', { imports: { imports: 'none' } }],
    ] as const) {
      expect(() => filter({ name, args: [arg] }), `${name} ${JSON.stringify(arg)}`).not.toThrow()
    }
  })

  it('still filters the shapes it knows: middleware and Nitro imports', () => {
    const filter = installFilter()
    const app = { middleware: [{ name: 'convex-auth', path: base('better-auth/nuxt/middleware.js') }, { name: 'auth', path: base('better-auth/nuxt/middleware.js') }] }
    const nitro = { imports: { imports: [{ name: 'convexAuth', from: base('better-auth/nuxt/server.js') }, { name: 'convexAuth', as: 'backendAuth', from: base('better-auth/nuxt/server.js') }] } }
    filter({ name: 'app:resolve', args: [app] })
    filter({ name: 'nitro:config', args: [nitro] })
    expect(app.middleware.map(entry => entry.name)).toStrictEqual(['auth'])
    expect(nitro.imports.imports.map(entry => entry.as ?? entry.name)).toStrictEqual(['backendAuth'])
  })
})
