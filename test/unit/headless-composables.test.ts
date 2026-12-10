import { describe, expect, it } from 'vitest'
import { UI_ENTRIES } from '../../src/ui/registry'
import * as analytics from '../../src/nuxt/registry/analytics'
import * as auth from '../../src/nuxt/registry/auth'
import * as billing from '../../src/nuxt/registry/billing'
import * as data from '../../src/nuxt/registry/data'
import * as email from '../../src/nuxt/registry/email'
import * as ai from '../../src/nuxt/registry/ai'
import * as flags from '../../src/nuxt/registry/flags'
import * as jobs from '../../src/nuxt/registry/jobs'
import * as notifications from '../../src/nuxt/registry/notifications'
import * as protection from '../../src/nuxt/registry/protection'
import * as ui from '../../src/nuxt/registry/ui'

// One registered headless composable per public component: `use<ComponentName>`,
// or the public domain composable its logic already is, as the registry
// names it (`headless`). A component still without one says which PR
// brings it (`pending`).

const registered = new Set([analytics, auth, billing, data, email, ai, flags, jobs, notifications, protection, ui]
  .flatMap(module => Object.values(module))
  .filter((value): value is ReadonlyArray<{ name: string }> => Array.isArray(value))
  .flat()
  .map(entry => entry.name))
const components = UI_ENTRIES.filter(entry => entry.kind === 'component')

describe('headless composables', () => {
  it.each(components.filter(entry => !entry.pending).map(entry => [entry.name, entry] as const))('<%s> has one, registered', (_name, entry) => {
    expect(registered.has(entry.headless ?? `use${entry.name}`)).toBe(true)
  })

  it('names a mapping only where `use<ComponentName>` is not the composable', () => {
    expect(components.filter(entry => entry.headless === `use${entry.name}`).map(entry => entry.name)).toEqual([])
  })

  it('keeps no pending mark for a component whose composable is registered', () => {
    expect(components.filter(entry => entry.pending && registered.has(`use${entry.name}`)).map(entry => entry.name)).toEqual([])
  })

  it('leaves only the components whose composable another PR brings', () => {
    expect(Object.fromEntries(components.filter(entry => entry.pending).map(entry => [entry.name, entry.pending]))).toMatchInlineSnapshot(`
      {
        "AcceptInvitation": "account and admin views",
        "AccountData": "account and admin views",
        "AdminUsers": "account and admin views",
        "AdminWorkspaces": "account and admin views",
        "AuthForm": "account and admin views",
        "ConsentPrompt": "account and admin views",
        "OnboardingFlow": "account and admin views",
        "PricingTable": "billing shapes",
        "ProfileSettings": "account and admin views",
        "ReauthenticateDialog": "account and admin views",
        "SecuritySettings": "account and admin views",
        "WorkspaceSettings": "billing shapes",
      }
    `)
  })
})
