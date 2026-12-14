import { afterEach, describe, expect, it, vi } from 'vitest'
import { CAPABILITY_NAMES } from '../../src/capabilities'
import { CHECKS } from '../../src/diagnostics/checks'
import { checksFor, repairsFor } from '../../src/diagnostics/engine'
import { PREFLIGHT_CHECKS } from '../../src/diagnostics/preflight'
import { PROVIDER_SETTINGS, PUSH_DEPLOYMENT_ENV, REPAIR_FILES, REPAIRS, SYNC_EMAIL } from '../../src/diagnostics/repairs'
import { canPrompt } from '../../src/cli/contract'
import { asPerson } from '../helpers/person'

// One engine: each check is `{ id, capability, run, fix? }`, registered under
// its capability. `doctor`, `deploy`, the dev preflight, the DevTools tab and
// the MCP server all run these checks and only render what they find.

describe('the check registry', () => {
  it('registers every capability, and each check under its own', () => {
    expect(Object.keys(CHECKS)).toEqual(CAPABILITY_NAMES)
    for (const [capability, checks] of Object.entries(CHECKS)) {
      for (const check of checks) expect(check.capability, check.id).toBe(capability)
    }
  })

  it('names each check once, after its capability', () => {
    const ids = Object.values(CHECKS).flat().map(check => check.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const check of Object.values(CHECKS).flat()) expect(check.id.startsWith(`${check.capability}.`), check.id).toBe(true)
  })

  it('runs only the capabilities --only names, in capability order', () => {
    expect(new Set(checksFor(['email', 'auth']).map(check => check.capability))).toEqual(new Set(['auth', 'email']))
    expect(checksFor(['email', 'auth'])[0]!.capability).toBe('auth')
    expect(checksFor()).toHaveLength(Object.values(CHECKS).flat().length)
  })

  it('registers the dev preflight\'s checks too, which doctor reads its env from', () => {
    expect(PREFLIGHT_CHECKS.map(check => check.id)).toEqual(['data.backend-url', 'auth.env', 'email.env', 'billing.env'])
  })
})

describe('the repairs --fix makes', () => {
  it('are the ones the checks of a run name, each once, in their order', () => {
    expect(repairsFor()).toEqual(REPAIRS)
    expect(repairsFor(['data'])).toEqual([REPAIR_FILES, PUSH_DEPLOYMENT_ENV])
    expect(repairsFor(['email'])).toEqual([PUSH_DEPLOYMENT_ENV, SYNC_EMAIL, PROVIDER_SETTINGS])
    expect(repairsFor(['jobs'])).toEqual([])
  })
})

describe('whether a command may ask', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  const terminal = (isTTY: boolean) => vi.spyOn(process, 'stdin', 'get').mockReturnValue({ isTTY } as typeof process.stdin)

  it('asks a person at a terminal', () => {
    asPerson()
    terminal(true)
    expect(canPrompt(false)).toBe(true)
  })

  it('asks nobody under --json, without a terminal, in CI or under a coding agent', () => {
    asPerson()
    terminal(true)
    expect(canPrompt(true)).toBe(false)
    vi.stubEnv('CLAUDECODE', '1')
    expect(canPrompt(false)).toBe(false)
    asPerson()
    vi.stubEnv('CI', 'true')
    expect(canPrompt(false)).toBe(false)
    asPerson()
    terminal(false)
    expect(canPrompt(false)).toBe(false)
  })
})
