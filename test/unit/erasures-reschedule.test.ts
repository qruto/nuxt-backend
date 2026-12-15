import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConvexCliError, runConvex } from '#hub/convex-cli'
import { rescheduleErasures, rescheduleErasuresOnFix } from '../../src/cli/erasures'
import { changeConfirmation } from '../../src/cli/provider-fix'
import { overdueDeletionFindings } from '../../src/diagnostics/checks/auth'
import { RESCHEDULE_ACCOUNT_DELETIONS } from '../../src/diagnostics/repairs'

// The account deletions an earlier release scheduled under a function name
// this one moved: what `upgrade` and `doctor --fix` say and run, and what
// `doctor` finds. The deployment is a stand-in for the `convex` CLI; the
// functions it calls run for real in test/convex-component/account.test.ts.

vi.mock('#hub/convex-cli', async original => ({ ...await original<typeof import('#hub/convex-cli')>(), runConvex: vi.fn() }))

const refusal = (details: Partial<ConstructorParameters<typeof ConvexCliError>[1]> = {}, message = 'convex run exited with code 1') => new ConvexCliError(message, { code: 1, signal: null, timedOut: false, stderrTail: '', ...details })
const missing = () => {
  throw refusal({ missingFunction: true })
}

interface Deployment { deletions?: number, due?: number, retries?: number, sweeps?: string[], count?: () => void, reschedule?: () => void, register?: () => void }

/** What the deployment was asked to change, in order, reads aside, and the lines printed, in one list: which came first matters. */
let log: string[]
const print = (line: string) => void log.push(line)

/** A deployment whose lost erasures are counted until the app's function schedules them again. */
function deployment({ deletions = 0, due = 0, retries = 0, sweeps = [], count, reschedule, register }: Deployment) {
  let lost = { deletions, due, retries }
  vi.mocked(runConvex).mockImplementation(async (_root, args) => {
    const answer = (value: unknown) => ({ stdout: JSON.stringify(value), stderr: '' })
    if (args.includes('--inline-query')) return answer(sweeps)
    if (args.includes('erasures:lost')) {
      count?.()
      return answer(lost)
    }
    log.push(args.join(' '))
    if (args.includes('backend:eraseAccountData')) {
      reschedule?.()
      lost = { deletions: 0, due: 0, retries: 0 }
    }
    else {
      register?.()
    }
    return answer(null)
  })
}

const upgrade = (options: { prod?: boolean, dryRun?: boolean, command?: string } = {}) => rescheduleErasures('/app', { prod: false, dryRun: false, print, ...options })
const yes = vi.fn(async (_change: { description: string }) => true)
const fix = (confirm: (change: { description: string }) => Promise<boolean> = yes, prod = false) => rescheduleErasuresOnFix('/app', { prod, confirm, print })

beforeEach(() => {
  log = []
})
afterEach(() => {
  vi.clearAllMocks()
})

describe('upgrade on the account deletions an earlier release scheduled', () => {
  it('says what it will erase, then schedules them again, and counts them', async () => {
    deployment({ deletions: 3, due: 1, retries: 2 })
    expect(await upgrade()).toEqual({ state: 'rescheduled', deletions: 3, due: 1, retries: 2, sweeps: [] })
    expect(log).toEqual([
      '[nuxt-backend] upgrade will now schedule again the account deletions people asked for: 1 account whose deletion date has passed is erased for good now; 2 accounts are erased on their deletion dates; 2 erasures a provider refused are tried again. A deletion that was cancelled stays cancelled.',
      'run backend:eraseAccountData {"reschedule":true}',
    ])
  })

  it('runs on production with --prod, and names the command that runs it', async () => {
    deployment({ deletions: 1, due: 1 })
    expect((await upgrade({ prod: true, command: 'deploy' })).state).toBe('rescheduled')
    expect(log[0]).toContain('deploy will now')
    expect(vi.mocked(runConvex).mock.calls.every(([, args]) => args.includes('--prod'))).toBe(true)
  })

  it('changes nothing when none lost its call, and only counts on a dry run', async () => {
    deployment({})
    expect((await upgrade()).state).toBe('none')
    deployment({ deletions: 2, due: 2, sweeps: ['billingGiftSweep'] })
    expect(await upgrade({ dryRun: true })).toEqual({ state: 'pending', deletions: 2, due: 2, retries: 0, sweeps: [] })
    expect(log).toEqual([])
  })

  it('leaves a deployment without the function alone: its own calls still run until the push', async () => {
    deployment({ deletions: 2, due: 1, sweeps: ['billingGiftSweep'], count: missing })
    expect(await upgrade()).toMatchObject({ state: 'needs-push', deletions: 0, reason: expect.stringContaining('push it first') })
    expect(log).toEqual([])
  })

  it('fails with the line to keep when the app exports no such function, and still registers the sweeps', async () => {
    deployment({ deletions: 1, sweeps: ['billingGiftSweep', 'referralSweep'], reschedule: missing })
    expect(await upgrade()).toMatchObject({ state: 'failed', sweeps: ['gift', 'referral'], reason: expect.stringMatching(/^the deployment has no backend:eraseAccountData: .*export \* from 'nuxt-backend\/api'/) })
  })

  it('registers each sweep the component holds under this version\'s function, and reports one that refuses', async () => {
    deployment({ sweeps: ['billingGiftSweep', 'referralSweep'] })
    expect(await upgrade()).toEqual({ state: 'none', deletions: 0, due: 0, retries: 0, sweeps: ['gift', 'referral'] })
    expect(log).toEqual(['run backend:runGiftSweep {"op":"register"}', 'run backend:runReferralSweep {"op":"register"}'])
    deployment({ sweeps: ['billingGiftSweep'], register: () => {
      throw refusal({}, 'convex run exited with code 1: offline')
    } })
    expect(await upgrade()).toMatchObject({ state: 'failed', sweeps: [], reason: 'the gift sweep was not registered: convex run exited with code 1: offline' })
  })

  it('fails when some are still lost after it ran', async () => {
    vi.mocked(runConvex).mockImplementation(async (_root, args) => ({ stdout: args.includes('erasures:lost') ? '{"deletions":1,"due":0,"retries":0}' : '[]', stderr: '' }))
    expect(await upgrade()).toMatchObject({ state: 'failed', reason: 'the deployment still counts 1 erasure that nothing will run' })
  })

  it('skips a dev deployment it cannot read, and fails on production', async () => {
    vi.mocked(runConvex).mockRejectedValue(refusal())
    expect(await upgrade()).toMatchObject({ state: 'skipped', reason: expect.stringContaining('could not be read') })
    expect(await upgrade({ prod: true })).toMatchObject({ state: 'failed', reason: expect.stringContaining('production deployment\'s account deletions could not be read') })
  })
})

describe('doctor --fix on the account deletions', () => {
  it('asks first, with what it erases for good, then schedules them again', async () => {
    deployment({ deletions: 1, due: 1 })
    expect(await fix()).toBe('applied')
    expect(yes.mock.calls).toEqual([[{ description: 'Schedule again the account deletions people asked for: 1 account whose deletion date has passed is erased for good now. A deletion that was cancelled stays cancelled.' }]])
    expect(log).toEqual(['run backend:eraseAccountData {"reschedule":true}', '[nuxt-backend] doctor --fix: account deletions scheduled again.'])
  })

  it('changes nothing unconfirmed: without a terminal it says what it would do, and --yes does it', async () => {
    deployment({ deletions: 1, due: 1 })
    const asked = (confirmed: boolean) => changeConfirmation({ yes: confirmed, interactive: false, ask: async () => 'y', print })
    expect(await fix(asked(false), true)).toBe('declined')
    expect(log).toEqual([expect.stringContaining('would schedule again the account deletions')])
    expect(await fix(asked(true), true)).toBe('applied')
  })

  it('asks nothing when none lost its call, or the deployment cannot be read', async () => {
    deployment({})
    expect(await fix()).toBe('unchanged')
    vi.mocked(runConvex).mockRejectedValue(refusal())
    expect(await fix()).toBe('skipped')
    expect(yes).not.toHaveBeenCalled()
  })

  it('tells a deployment without the function to push first, and fails nothing', async () => {
    deployment({ deletions: 1, count: missing })
    expect(await fix(yes, true)).toBe('skipped')
    expect(yes).not.toHaveBeenCalled()
    expect(log).toEqual([expect.stringMatching(/skipped: .* Push this version first \(npx nuxt-backend deploy\)/)])
  })

  it('fails the repair when the deployment refuses', async () => {
    deployment({ deletions: 1, reschedule: () => {
      throw refusal({}, 'convex run exited with code 1: offline')
    } })
    expect(await RESCHEDULE_ACCOUNT_DELETIONS.run({ rootDir: '/app', prod: false, interactive: true, confirm: yes, print, wants: () => true })).toEqual({ failed: true })
    expect(log.at(-1)).toContain('failed: convex run exited with code 1: offline')
  })
})

describe('doctor\'s account-deletions finding', () => {
  const overdue = (count: unknown) => vi.mocked(runConvex).mockResolvedValue({ stdout: JSON.stringify({ overdue: count }), stderr: '' })

  it('counts the deletions more than a day late, and nothing else of them', async () => {
    overdue(2)
    const [found] = await overdueDeletionFindings('/app', { prod: true })
    expect(found).toMatchObject({ id: 'account-deletions', status: 'warn', message: expect.stringMatching(/^2 accounts were to be erased more than a day ago, and are still there/), fixHint: expect.stringContaining('npx nuxt-backend doctor --fix --prod') })
    const query = vi.mocked(runConvex).mock.calls[0]![1].at(-1)!
    expect(query).toContain(`Date.now() - ${24 * 60 * 60 * 1000}`)
    expect(query).toMatch(/return \{ overdue: rows\.length \}$/)
    overdue(1000)
    expect((await overdueDeletionFindings('/app', { prod: false }))[0]!.message).toMatch(/^1,000 or more accounts were/)
  })

  it('passes when none is late, and says nothing of a deployment it cannot read', async () => {
    overdue(0)
    expect((await overdueDeletionFindings('/app', { prod: true }))[0]).toMatchObject({ status: 'pass' })
    vi.mocked(runConvex).mockRejectedValue(refusal())
    expect(await overdueDeletionFindings('/app', { prod: true })).toEqual([])
  })
})
