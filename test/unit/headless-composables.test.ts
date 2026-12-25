import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { UI_ENTRIES } from '../../src/ui/registry'
import * as ai from '../../src/nuxt/registry/ai'
import * as analytics from '../../src/nuxt/registry/analytics'
import * as auth from '../../src/nuxt/registry/auth'
import * as billing from '../../src/nuxt/registry/billing'
import * as data from '../../src/nuxt/registry/data'
import * as email from '../../src/nuxt/registry/email'
import * as flags from '../../src/nuxt/registry/flags'
import * as jobs from '../../src/nuxt/registry/jobs'
import * as notifications from '../../src/nuxt/registry/notifications'
import * as protection from '../../src/nuxt/registry/protection'
import * as ui from '../../src/nuxt/registry/ui'

// One headless composable per public component. What only that component's
// markup would use is `use<ComponentName>`, imported from
// `#backend/headless`, as is a part's that has one (`useWorkspaceBilling`); where the logic already is a public composable of its
// domain, that one is auto-imported and the registry names it (`headless`).

const autoImported = new Set([ai, analytics, auth, billing, data, email, flags, jobs, notifications, protection, ui]
  .flatMap(module => Object.values(module))
  .filter((value): value is ReadonlyArray<{ name: string }> => Array.isArray(value))
  .flat()
  .map(entry => entry.name))
const source = readFileSync(join(import.meta.dirname, '../../src/runtime/headless.ts'), 'utf8')
const headless = [...source.matchAll(/^export \{([^}]+)\} from/gm)].flatMap(([, names]) => names!.split(',').map(name => name.trim()).filter(Boolean))
const components = UI_ENTRIES.filter(entry => entry.kind === 'component')

describe('headless composables', () => {
  it.each(components.map(entry => [entry.name, entry] as const))('<%s> has one', (_name, entry) => {
    if (entry.headless) expect(autoImported.has(entry.headless)).toBe(true)
    else expect(headless).toContain(`use${entry.name}`)
  })

  it('exports nothing else from `#backend/headless`, and auto-imports none of it', () => {
    expect(headless).toHaveLength(new Set(headless).size)
    expect(headless.filter(name => !UI_ENTRIES.some(entry => entry.kind !== 'internal' && !entry.headless && `use${entry.name}` === name))).toEqual([])
    expect(headless.filter(name => autoImported.has(name))).toEqual([])
  })
})
