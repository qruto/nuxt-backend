import { addImports, type Resolver } from '@nuxt/kit'
import * as ai from './ai'
import * as analytics from './analytics'
import * as auth from './auth'
import * as billing from './billing'
import * as data from './data'
import * as email from './email'
import * as flags from './flags'
import * as jobs from './jobs'
import * as notifications from './notifications'
import * as protection from './protection'
import * as ui from './ui'
import type { Composable } from './shared'

// What the module registers by name — the composables, components, server
// imports and route middleware every app gets — and the `#backend/*`
// fallback types. One file per capability (auth.ts, billing.ts, …), each
// listing its own composables and registering its own components, server
// imports and route middleware; this index composes them. ui.ts holds what
// is no capability's, brand.ts the base module's names this package hides.

export { registerPageAccess } from './auth'
export { hideBaseBrandNames } from './brand'
export { registerBackendApi, registerBaseComponentAliases } from './data'
export { lazily, lazyComponentModule } from './ui'

/**
 * Every composable the module auto-imports but `useAuth`, in the order it
 * has always registered them, which the generated reference and the agent
 * skills list them in (test/unit/nuxt-registry.test.ts holds it): a
 * capability's composables where the order runs them together, its later
 * ones where it does not. A new composable joins its capability's last
 * group; scripts/lib/surface.mjs reads this list.
 */
const COMPOSABLES: readonly Composable[] = [
  ...data.client,
  ...auth.signIn,
  ...data.search,
  ...billing.commerce,
  ...auth.factors,
  ...data.presence,
  ...auth.account,
  ...flags.rollout,
  ...auth.access,
  ...data.storage,
  ...notifications.inbox,
  ...email.preferences,
  ...notifications.devices,
  ...email.contact,
  ...protection.reports,
  ...analytics.activation,
  ...flags.experiments,
  ...ui.shell,
  ...email.support,
  ...ui.errors,
  ...billing.format,
  ...ui.config,
  ...auth.returnPath,
  ...auth.views,
  ...email.delivery,
  ...jobs.workflows,
  ...ai.generation,
  ...protection.humanCheck,
]

/**
 * Expose the SaaS layer as Nuxt auto-imports — one name per concept. The core
 * data composables (`useQuery`, `useMutation`, ...) come from
 * `nuxt-convex-module`; `useAuth` is this package's extended service over
 * the base module's, whose own name {@link hideBaseBrandNames} hides. In
 * Convex Auth mode (`betterAuth: false`) neither `useAuth` nor the
 * Nitro `backendAuth` is registered: both read Better Auth's session, and
 * the base module's `useAuthActions` and `setupConvexAuthNuxt` stand in.
 */
export function registerSaasComposables(resolver: Resolver, { betterAuth = true }: { betterAuth?: boolean } = {}): void {
  if (betterAuth) auth.registerSession(resolver)
  ui.registerComponents(resolver)
  for (const { name, from } of COMPOSABLES) {
    const composable = { name, from: resolver.resolve(from) }
    addImports(composable)
  }
  if (betterAuth) auth.registerBackendAuth(resolver)
}
