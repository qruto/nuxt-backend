import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { DOCS_VERSION } from '../../website/shared/docs-version'
import { GROUPS, INVARIANTS, invariantStatus } from '../../src/guidance/invariants'
import { ADMIN_GATE_EXEMPTIONS, DOMAIN_EXEMPTIONS } from './exemptions'

// The registry of guarantees (src/guidance/invariants.ts), held to itself:
// fifteen ids, each in a group, each naming the test files that hold it or
// the pull request that adds the rest. The ratchet is the release: once the
// line the docs describe is released (website/shared/docs-version.ts, which
// flips in the release pull request), no guarantee may still be pending, so
// a release cannot claim one no test holds.

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
/** A pull request of the 0.7.0 plan, as the plan and the authorization gaps name one: `A4`, `B2c`, `C2`. */
const PULL_REQUEST = /^[A-Z][A-Z0-9]*\d[a-z]?$/

describe('the guarantees', () => {
  test('are S1 to S15, once each', () => {
    expect(INVARIANTS.map(item => item.id).sort()).toEqual(Array.from({ length: 15 }, (_, index) => `S${index + 1}`).sort())
  })

  test('each sit in a group the page lists, and every group holds one', () => {
    const groups = GROUPS.map(group => group.name)
    for (const item of INVARIANTS) expect(groups, item.id).toContain(item.group)
    for (const group of groups) expect(INVARIANTS.some(item => item.group === group), group).toBe(true)
  })

  test.each(INVARIANTS.map(item => [item.id, item] as const))('%s names the tests that hold it, or the pull request that adds them', (_, item) => {
    expect(item.tests.length > 0 || item.pending !== undefined, 'no test and nothing pending').toBe(true)
    if (item.pending !== undefined) expect(item.pending).toMatch(PULL_REQUEST)
    expect(new Set(item.tests).size, 'a test file named twice').toBe(item.tests.length)
    for (const file of item.tests) expect(existsSync(`${ROOT}${file}`), `${file} does not exist`).toBe(true)
    expect(invariantStatus(item)).toBe(item.tests.length > 0 && item.pending === undefined ? 'Tested' : 'Planned for 0.7.0')
  })

  test('are none of them pending once the release line is released', () => {
    const pending = DOCS_VERSION.released ? INVARIANTS.filter(item => item.pending !== undefined).map(item => `${item.id} (${item.pending})`) : []
    expect(pending, 'land the pull request, or hold `released` until it does').toEqual([])
  })

  // An exemption of test/security/functions.test.ts lets a guarantee break
  // for some functions: the guarantee is not whole until it goes, so it stays
  // pending on the pull request that removes it.
  test('stay pending on the pull request of every exemption that names them', () => {
    const exempted = [
      ...DOMAIN_EXEMPTIONS.flatMap(exemption => Object.keys(exemption.functions).map(id => [id, exemption.removedBy] as const)),
      ...ADMIN_GATE_EXEMPTIONS.map(exemption => ['S5', exemption.removedBy] as const),
    ]
    for (const [id, removedBy] of exempted) {
      expect(removedBy, id).toMatch(PULL_REQUEST)
      expect(INVARIANTS.find(item => item.id === id)?.pending, `${id} is exempted until ${removedBy}`).toBe(removedBy)
    }
  })
})
