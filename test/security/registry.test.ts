import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { GROUPS, INVARIANTS } from '../../src/guidance/invariants'

// The registry of guarantees (src/guidance/invariants.ts), held to itself:
// fifteen ids, each in a group, each naming the test files that hold it, so
// the docs cannot claim one no test holds.

const ROOT = fileURLToPath(new URL('../../', import.meta.url))

describe('the guarantees', () => {
  test('are S1 to S16, once each', () => {
    expect(INVARIANTS.map(item => item.id).sort()).toEqual(Array.from({ length: 16 }, (_, index) => `S${index + 1}`).sort())
  })

  test('each sit in a group the page lists, and every group holds one', () => {
    const groups = GROUPS.map(group => group.name)
    for (const item of INVARIANTS) expect(groups, item.id).toContain(item.group)
    for (const group of groups) expect(INVARIANTS.some(item => item.group === group), group).toBe(true)
  })

  test.each(INVARIANTS.map(item => [item.id, item] as const))('%s names the tests that hold it', (_, item) => {
    expect(item.tests.length, 'no test').toBeGreaterThan(0)
    expect(new Set(item.tests).size, 'a test file named twice').toBe(item.tests.length)
    for (const file of item.tests) expect(existsSync(`${ROOT}${file}`), `${file} does not exist`).toBe(true)
  })
})
