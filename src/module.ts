import { defineNuxtModule, addNitroPlugin, addPlugin, addServerHandler, createResolver } from '@nuxt/kit'
import { defu } from 'defu'
import type { ModuleDependencies, Nuxt } from '@nuxt/schema'
import { dependencyRange, moduleDir, packageVersion, runsFromSource } from './dirs'
import { backendAppConfigDefaults, type BackendAppConfigInput } from './runtime/config'
import { deriveDeploymentUrls, resolveClientUrl, resolveSiteUrl } from './deployment'
import { registerBackendAliases } from './aliases'
import { pagesOf, resolveAuthPath, resolvePagePath, type PublishedPages } from './pages'
import { registerDevtoolsPanel, runPreflight } from './nuxt/dev'
import { registerI18nMessages } from './nuxt/i18n'
import { registerLabels } from './nuxt/labels'
import { registerAgents } from './nuxt/agents'
import { type BuildCapabilities, buildCapabilities } from './nuxt/capabilities'
import type { PolicyExceptions } from './runtime/server/csp'
import { VISITOR_IP_ROUTE } from './convex/core/constants'
import { monitoringDependency, monitoringWiring, registerMonitoring, type MonitoringPublicConfig } from './nuxt/monitoring'
import { readModuleOptions, settleModuleOptions, type ModuleOptions, type ModuleRedirectsOptions } from './nuxt/options'
import { registerModulePages } from './nuxt/pages'
import { registerInstallable } from './nuxt/installable'
import { registerConfigFile } from './nuxt/config-file'
import { COMPOSABLE_NAMES, hideBaseBrandNames, registerBackendApi, registerBaseComponentAliases, registerPageAccess, registerSaasComposables } from './nuxt/registry'
import { imageDependency } from './nuxt/image'
import { registerStyles } from './nuxt/styles'
import { registerPhotoDecoder } from './nuxt/photos'
import { registerProtection } from './nuxt/protection'
import { registerProgramPaths } from './nuxt/program-paths'
import { registerSecurityRules, securityDefaults, securityDevOverrides, securityDisabled } from './nuxt/security'
import { keepDevModulesUncached } from './nuxt/development'
import { registerSearchIndexing } from './nuxt/site'

// The module definition; the helpers setup calls live in nuxt/, one file
// per concern.

// The page guard's vocabulary: the rules `definePageMeta({ auth })` takes, and
// what its 403 carries in `error.data`, for a typed `error.vue`.
export type { AccessDeniedData, PageAccessRules } from './runtime/auth/utils/access-rules'
export type { AdminTabMeta } from './runtime/auth/components/admin/admin-tabs'
export type { ModuleOptions } from './nuxt/options'

/** The install and upgrade steps a published build declares (see `runsFromSource`). */
const lifecycleHooks = {
  async onInstall(nuxt: Nuxt): Promise<void> {
    const { installProject } = await import('./nuxt/install')
    await installProject(nuxt)
  },
  async onUpgrade(_nuxt: Nuxt, _options: ModuleOptions, previousVersion: string): Promise<void> {
    const { announceUpgrade } = await import('./nuxt/install')
    announceUpgrade(previousVersion, packageVersion())
  },
}

export default defineNuxtModule<ModuleOptions>({
  meta: {
    name: 'nuxt-backend',
    version: packageVersion(),
    configKey: 'backend',
    // Surfaced by Nuxt DevTools and the nuxt/modules registry (which reads it
    // from dist/module.json and uses it as the listing's website).
    docs: 'https://nuxt-backend.dev',
    // From 4.7.0: the server code is written against `nuxt/server`, which
    // ships in 4.6, and nuxt-convex-module 0.12 needs 4.6 too, but 4.6 no
    // longer builds with Vite 8.4 (rolldown refuses Nuxt's `unctx` import). Not Nuxt 5
    // yet: the package's server code and nuxt-security still run on h3 1, and on Nuxt 5 Nuxt disables
    // the module with its own incompatibility warning instead of letting it
    // fail at runtime.
    compatibility: { nuxt: '^4.7.0' },
  },
  // `npx nuxt module add nuxt-backend` is the whole install: its `nuxt
  // prepare` calls onInstall once, and at an interactive terminal it sets the
  // project up as `npx nuxt-backend init` does, installing `convex` too. On a
  // newer version than the app recorded, onUpgrade says what to run.
  // Nuxt records the version in the app's `.nuxtrc` (`setups.nuxt-backend`)
  // for any module that declares either hook, so only a published build
  // declares them: run from source, in this repository's own prepare, there
  // is no app to set up and nothing to record. Lazy: none of it loads on a
  // normal start.
  ...(runsFromSource ? {} : lifecycleHooks),
  // The Convex + Better Auth framework integration. Declared as a
  // module dependency (not `installModule`) so Nuxt dedupes it when the app
  // lists it too, and so its own dependencies (nuxt-security with the
  // Convex-aware CSP) chain through. `defaults` forward the `backend.*`
  // options (user `convex.*` config wins over them); `overrides` force-enable
  // the integrations this package bundles. Each `version` is the range this
  // package declares for that module, so a second, mismatched copy the app
  // installs fails with Nuxt's own error instead of half-working.
  moduleDependencies: (nuxt): ModuleDependencies => {
    // Nuxt resolves the dependencies before any module's setup runs: the
    // options are read and checked here, once, and setup reads the same object.
    const backend = readModuleOptions(nuxt)
    const convex = ((nuxt.options as unknown as Record<string, unknown>).convex ?? {}) as Record<string, unknown>
    const resolver = createResolver(moduleDir)
    // The page guard redirects to the sign-in page's path, wherever it
    // mounts (and whether the module's page or the app's own serves it).
    const loginPath = resolvePagePath(backend.pages, 'login')
    // Both URLs are derivable from the deployment slug the platform CLI
    // writes to .env.local, so neither is required config. This package's own
    // env names are NUXT_PUBLIC_BACKEND_URL, and NUXT_PUBLIC_BACKEND_SITE_URL
    // for a custom domain in front of the HTTP routes, whose origin otherwise
    // derives from the first; precedence for the url *default* is
    // backend.url → that name → derived, and the site URL is always the same
    // deployment's. Both reach the base module as its `url` and `siteUrl`
    // defaults here, and at runtime through runtime/server/backend-url. An
    // app's own `convex.url` wins over the default, so it is counted here.
    const sources = {
      url: (typeof convex.url === 'string' && convex.url) || backend.url,
      env: process.env,
      derived: deriveDeploymentUrls(nuxt.options.rootDir),
    }
    const url = resolveClientUrl(sources)
    const siteUrl = resolveSiteUrl(sources)
    return {
      // The error-reporting SDK's module, only once it is installed and a
      // DSN is set: an app without either never bundles it (an optional
      // peer). Its defaults point it at the package's own config files. The
      // same decision registers the capture plugins in setup.
      ...monitoringDependency(monitoringWiring(nuxt), resolver),
      // Installed here, by this package, so every app gets the security
      // headers and the Convex-aware CSP the docs promise. The base module
      // treats nuxt-security as optional and only auto-detects a package the
      // app itself declares; its `convex.security` default below is read at
      // its own setup, after Nuxt has already resolved the module graph, so
      // asking the base module alone would register its CSP plugin against a
      // nuxt-security that was never installed. First in the list, so it is
      // set up before the base module looks for it. `security: false` in
      // nuxt.config still disables it outright (nuxt-security's own switch).
      // Its defaults add the nonce and, in a production build, Trusted Types; in
      // development its overrides keep off what breaks a local server, unless the
      // app turns one on under `$development` (src/nuxt/security.ts).
      ...(securityDisabled(nuxt)
        ? {}
        : { 'nuxt-security': { version: dependencyRange('nuxt-security'), defaults: securityDefaults(nuxt.options.dev), ...(nuxt.options.dev ? { overrides: securityDevOverrides(nuxt) } : {}) } }),
      // <NuxtImg provider="backend"> once the app adds @nuxt/image: the
      // provider and the deployment's file hosts as its defaults.
      ...imageDependency(resolver, [url, siteUrl]),
      'nuxt-convex-module': {
        version: dependencyRange('nuxt-convex-module'),
        defaults: {
          url,
          // A platform build that knows only the client URL still gets its
          // HTTP-actions origin (the .site twin of a .cloud URL).
          siteUrl,
          // nuxt-security is this package's dependency, not the app's, and the
          // base module only auto-detects a package the app itself declares —
          // so ask for it outright (the module itself installs it, above).
          // Every app gets the security headers and the Convex-aware CSP the
          // docs promise; a user's `convex.security: false` still wins over
          // this default.
          security: true,
          // The base module rewrites a plain `nuxt dev` script to
          // `convex dev --start "nuxt dev"` on `nuxt dev` and `nuxt prepare`.
          // Here that command never starts Nuxt on a new deployment: the
          // scaffold's `env` requires AUTH_SECRET and SITE_URL, the
          // first push fails without them, Convex only starts the child after a
          // successful push, and the values come from `nuxt-backend dev`'s env
          // provisioning, which runs before Convex does. So the scripts stay the
          // app's own; a user's `convex.devScript: true` still wins.
          devScript: false,
        },
        overrides: {
          // Better Auth with this package's passwordless client (OTP +
          // passkeys). A user-supplied `convex.betterAuth` object is spread
          // over the package's seed, so its fields win (a custom `authClient`
          // replaces ours) while an object that only sets other options
          // (`crossDomainCallbackRoute`, …) keeps the bundled client. Only a
          // disable is overridden outright. Better Auth is this package's one
          // auth: the base module's Convex Auth stays off, even where
          // @convex-dev/auth is installed.
          betterAuth: {
            authClient: resolver.resolve('./runtime/auth/client/auth-client'),
            loginPath,
            // The same-origin proxy route (`betterAuth.authRoute` in the base
            // module since 0.12): `pages.auth`, `/api/auth` by default.
            authRoute: resolveAuthPath(backend.pages),
            ...(typeof convex.betterAuth === 'object' && convex.betterAuth !== null ? convex.betterAuth : {}),
          },
          convexAuth: false,
          // The base module's Polar switch only registers <CheckoutLink> and
          // <CustomerPortalLink>, which the package's own billing components
          // replace on every provider.
          polar: false,
          // This package's auth story is Better Auth — don't let auto-detect
          // enable a second auth provider just because its SDK is resolvable.
          clerk: false,
          auth0: false,
        },
      },
    }
  },
  async setup(given, nuxt) {
    // Nuxt's merge, an installModule call's options included: the dependency
    // phase read the inline ones and the `backend` key alone.
    const options = settleModuleOptions(nuxt, given)
    const resolver = createResolver(moduleDir)

    // `#backend/*` — the backend-branded aliases for the Convex functions
    // folder (same targets as the base module's `#convex/*`).
    registerBackendAliases(nuxt, resolver.resolve('./runtime'))
    registerBackendApi(resolver, nuxt)
    // In development, no module of the dev server stays in the browser's
    // cache, where Safari mixed old copies of Vue with new ones.
    keepDevModulesUncached(nuxt)

    // The content layer: `appConfig.backend` (plan catalog, labels, brand).
    // defu keeps user `app.config.ts` values winning and HMR-reactive. Cast:
    // in a consumer typecheck the resolved AppConfig narrows `backend` to the
    // app's literal config (empty catalog arrays included), which the
    // defaults-merge intentionally widens — the two never overlap enough for a
    // direct assertion.
    nuxt.options.appConfig.backend = defu(
      nuxt.options.appConfig.backend as BackendAppConfigInput | undefined,
      backendAppConfigDefaults,
    ) as unknown as typeof nuxt.options.appConfig.backend

    // A server that starts with only NUXT_PUBLIC_BACKEND_URL gets the base
    // module's two URLs from it (the render's auth-token prefetch needs the site one).
    const backendUrl = resolver.resolve('./runtime/server/backend-url')
    addNitroPlugin({ nitro2: backendUrl, nitro3: backendUrl })

    registerSaasComposables(resolver)
    // The English labels by group: a page ships the groups its components read.
    registerLabels(resolver)
    // The package's messages for an app's @nuxtjs/i18n, when it has one.
    registerI18nMessages(resolver, nuxt)

    // The tokens and each detected capability's component styles, first in
    // line and layered (`@layer nuxt-backend`), so any app rule wins over
    // them; none with `css: false` (src/nuxt/styles.ts).
    const capabilities = await buildCapabilities(nuxt)
    registerStyles(options.css, capabilities, resolver, nuxt)

    // The page guard, the one way a page says who may open it: `definePageMeta({ auth })`.
    registerPageAccess(resolver, nuxt)
    // The noindex meta tag without @nuxtjs/robots, and a preview build's own
    // site for the app's SEO modules, never indexable (src/nuxt/site.ts).
    registerSearchIndexing(resolver, nuxt)
    // What reads the Better Auth session.
    registerAccountPlugins(options, capabilities, resolver)
    // The narrow Trusted Types `default` policy, for code that writes a sink without one of its own.
    if (!securityDisabled(nuxt)) addPlugin({ src: resolver.resolve('./runtime/plugins/trusted-types.client'), mode: 'client' })
    // The headers' exceptions for what other sites load, and Content's WebAssembly.
    registerSecurityRules(resolver, nuxt)
    // One reload for a page whose code failed to load before the app started (production
    // builds): the inline script, and the client plugin that tells it the app started.
    if (!nuxt.options.dev && options.chunkRecovery !== false) {
      const chunkRecovery = resolver.resolve('./runtime/server/chunk-recovery')
      addNitroPlugin({ nitro2: chunkRecovery, nitro3: chunkRecovery })
      addPlugin({ src: resolver.resolve('./runtime/plugins/chunk-recovery.client'), mode: 'client' })
    }
    registerBaseComponentAliases()
    hideBaseBrandNames(nuxt, COMPOSABLE_NAMES)

    // The pages of a domain the app lacks stay out: no billing, no pricing page.
    const pagesInfo = registerModulePages({ ...options, pages: pagesOf(options.pages, capabilities) }, resolver, nuxt)
    // The paths people's AI assistants call on the app's own address.
    if (capabilities.agents) registerAgents(options, resolver, nuxt)
    // The paths the backend links to, and the brand and the labels its emails and
    // notifications read, carried from this config and app.config into the functions directory.
    registerConfigFile(options, nuxt)
    // The web push worker, and the web app manifest from the brand and two icons.
    registerInstallable(resolver, nuxt, options.installable)

    // After the pages: it adds to the public runtime config they publish.
    registerProtection(resolver, nuxt)
    // preparePhoto's HEIC decoder, an optional peer: a stand-in when the app has none.
    registerPhotoDecoder(resolver, nuxt)
    // Error reports, cron check-ins and the health route (the monitoring layer).
    registerMonitoring(resolver, nuxt)
    // The visitor's address for the billing provider's local pricing: a checkout is created on the deployment.
    addServerHandler({ route: VISITOR_IP_ROUTE, method: 'get', handler: { nuxt: resolver.resolve('./runtime/server/visitor-ip') } })
    // The API of an app that issues API keys, on the app's own address.
    registerProgramPaths(capabilities.api.map(version => `/api/${version}/**`), resolver)
    // The preflight checks the env a first run needs, and a build's backend URL.
    runPreflight(options, nuxt)

    // The Backend tab in Nuxt DevTools, where a panel can be opened (nuxt/dev.ts).
    await registerDevtoolsPanel(options, resolver, nuxt, pagesInfo)
  },
})

// Typed `appConfig.backend` (content layer) and
// `runtimeConfig.public.backend.pages` (where each page mounts: every page
// does) for consumers. Same augmentation target as the
// base module's runtime-config typing (`@nuxt/schema`), not `nuxt/schema`,
// which only re-exports it: augmented through the re-export, this
// `AppConfigInput` did not merge with the other modules' and the website's
// `app.config.ts` (its UI library's keys) stopped type-checking.
declare module '@nuxt/schema' {
  interface AppConfigInput {
    backend?: BackendAppConfigInput
  }
  interface PublicRuntimeConfig {
    backend: {
      /** Each page key's path, `false` for a page turned off, and `auth`, the auth route (`backend.pages.auth`). */
      pages: PublishedPages
      /** `backend.redirects`, defaults filled in. */
      redirects: Required<ModuleRedirectsOptions>
      /** BotID checks requests in the browser: a build on Vercel. */
      botDetection: boolean
      /** The bot check's challenge site key, or empty: `NUXT_PUBLIC_BACKEND_CHALLENGE_SITE_KEY`. */
      challengeSiteKey: string
      /** The DSN the browser reports errors to, empty when nothing is wired. */
      monitoring: MonitoringPublicConfig
      /**
       * Which of the app's domains exist, as the build read them: the admin
       * console's tabs and the shell's bell show by it, and a page of yours
       * can show its prices by it.
       */
      capabilities: BuildCapabilities
      /**
       * An SEO module is installed, as the build detected it: the pricing
       * page adds Open Graph tags and schema.org products. Detected, never
       * a switch to set.
       *
       * @internal
       */
      seo: boolean
    }
  }
  interface RuntimeConfig {
    /**
     * The policy plugin's build-time exceptions (server only):
     * src/runtime/server/security-policy.ts.
     *
     * @internal
     */
    backendPolicy?: PolicyExceptions
    /** What the app's health route tells the backend it asks (server only). */
    backendHealth: {
      /** The deployment kind the build ran against, for the detail's wording; empty when none. */
      deployment: string
    }
  }
}

/** The client plugins that read the Better Auth session, each for a feature it carries, and only with that feature's domain. */
function registerAccountPlugins(options: ModuleOptions, capabilities: BuildCapabilities, resolver: ReturnType<typeof createResolver>): void {
  // Off a guarded page to sign-in when the session ends under it.
  addPlugin({ src: resolver.resolve('./runtime/plugins/session-ended'), mode: 'client' })
  // A new account to its first run at /welcome, once.
  if (options.pages?.welcome !== false) addPlugin({ src: resolver.resolve('./runtime/plugins/onboarding-redirect'), mode: 'client' })
  // A return from checkout: the parameter off the address, the entitlements refreshed once.
  if (capabilities.billing) addPlugin({ src: resolver.resolve('./runtime/plugins/checkout-return'), mode: 'client' })
  // A campaign link's UTM values, sent once for a signed-in person: the growth funnel's first touch.
  addPlugin({ src: resolver.resolve('./runtime/plugins/first-touch'), mode: 'client' })
  // App activity and the browser's time zone, once a day: the sunset rule and quiet hours read them.
  if (capabilities.notifications) addPlugin({ src: resolver.resolve('./runtime/plugins/email-presence'), mode: 'client' })
  // The passkey ceremony, loaded once the page is idle (a tap then runs it straight through).
  addPlugin({ src: resolver.resolve('./runtime/plugins/passkey-ceremony'), mode: 'client' })
}
