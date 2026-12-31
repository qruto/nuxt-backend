import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConvexCliError, runConvex } from '#hub/convex-cli'
import { changeConfirmation } from '../../src/cli/provider-fix'
import { overdueDeletionFindings } from '../../src/diagnostics/checks/auth'
import { ERASE_OVERDUE_ACCOUNTS } from '../../src/diagnostics/repairs'
import type { ConfirmChange } from '../../src/cli/provider-fix'

// The account deletions whose call never came: what `doctor` finds, and what
// `doctor --fix` asks and runs. The deployment is a stand-in for the `convex`
// CLI; the functions it calls run for real in
// test/convex-component/account.test.ts.

vi.mock('#hub/convex-cli', async original => ({ ...await original<typeof import('#hub/convex-cli')>(), runConvex: vi.fn() }))

const refusal = (missingFunction = false) => new ConvexCliError('convex run exited with code 1: offline', { code: 1, signal: null, timedOut: false, stderrTail: '', missingFunction })

/** What was run on the deployment and printed, in one list: which came first matters. */
let log: string[]
const print = (line: string) => void log.push(line)

/** A deployment with this many overdue deletions, whose erasure answers with `erase`. */
function deployment(overdue: number, erase: () => void = () => {}) {
  vi.mocked(runConvex).mockImplementation(async (_root, args) => {
    if (args.includes('erasures:overdueDeletions')) return { stdout: JSON.stringify(Array.from({ length: overdue }, (_, at) => at)), stderr: '' }
    log.push(args.join(' '))
    erase()
    return { stdout: 'null', stderr: '' }
  })
}

const yes = vi.fn(async (_change: { description: string }) => true)
const fix = (confirm: ConfirmChange = yes, prod = false) => ERASE_OVERDUE_ACCOUNTS.run({ rootDir: '/app', prod, interactive: true, confirm, print, wants: () => true })

beforeEach(() => {
  log = []
})
afterEach(() => {
  vi.clearAllMocks()
})

describe('doctor --fix on the account deletions', () => {
  it('asks first, naming what it erases for good, then erases', async () => {
    deployment(1)
    await fix()
    expect(yes.mock.calls).toEqual([[{ description: 'Erase 1 account whose deletion date has passed, for good, as its owner asked.' }]])
    expect(log).toEqual(['run backend:runErasure {"overdue":true}', '[nuxt-backend] doctor --fix: account deletions started.'])
    deployment(2)
    await fix()
    expect(yes.mock.calls.at(-1)![0].description).toBe('Erase 2 accounts whose deletion date has passed, for good, as their owners asked.')
  })

  it('runs on production with --prod', async () => {
    deployment(1)
    await fix(yes, true)
    expect(vi.mocked(runConvex).mock.calls.every(([, args]) => args.includes('--prod'))).toBe(true)
  })

  it('changes nothing unconfirmed: without a terminal it says what it would do, and --yes does it', async () => {
    deployment(1)
    const asked = (confirmed: boolean) => changeConfirmation({ yes: confirmed, interactive: false, ask: async () => 'y', print })
    expect(await fix(asked(false))).toBeUndefined()
    expect(log).toEqual([expect.stringContaining('would erase 1 account')])
    await fix(asked(true))
    expect(log.at(-2)).toBe('run backend:runErasure {"overdue":true}')
  })

  it('asks nothing when none is overdue, or when the deployment cannot be read', async () => {
    deployment(0)
    await fix()
    expect(log).toEqual([])
    vi.mocked(runConvex).mockRejectedValue(refusal())
    expect(await fix()).toBeUndefined()
    expect(log).toEqual([expect.stringMatching(/account deletions skipped: the deployment could not be read/)])
    expect(yes).not.toHaveBeenCalled()
  })

  it('fails when the deployment refuses, and names the line to keep when the app exports no such function', async () => {
    deployment(1, () => {
      throw refusal()
    })
    expect(await fix()).toEqual({ failed: true })
    expect(log.at(-1)).toContain('failed: convex run exited with code 1: offline')
    deployment(1, () => {
      throw refusal(true)
    })
    expect(await fix()).toEqual({ failed: true })
    expect(log.at(-1)).toMatch(/failed: the deployment has no backend:runErasure: .*export \* from 'nuxt-backend\/api'/)
  })
})

describe('doctor\'s account-deletions finding', () => {
  it('counts the deletions more than a day late', async () => {
    deployment(2)
    expect((await overdueDeletionFindings('/app', { prod: true }))[0]).toMatchObject({ id: 'account-deletions', status: 'warn', message: expect.stringMatching(/^2 accounts were to be erased more than a day ago, and are still there/), fixHint: expect.stringContaining('npx nuxt-backend doctor --fix --prod') })
    deployment(1000)
    expect((await overdueDeletionFindings('/app', { prod: false }))[0]!.message).toMatch(/^1,000 or more accounts were/)
  })

  it('passes when none is late, and says nothing of a deployment it cannot read', async () => {
    deployment(0)
    expect((await overdueDeletionFindings('/app', { prod: true }))[0]).toMatchObject({ status: 'pass' })
    vi.mocked(runConvex).mockRejectedValue(refusal())
    expect(await overdueDeletionFindings('/app', { prod: true })).toEqual([])
  })
})
