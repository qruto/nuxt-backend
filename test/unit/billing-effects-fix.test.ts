import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConvexCliError, runConvex } from '#hub/convex-cli'
import { retryEffectsOnFix } from '../../src/cli/billing/effects'
import { changeConfirmation } from '../../src/cli/provider-fix'
import { RETRY_BILLING_EFFECTS } from '../../src/diagnostics/repairs'

// `doctor --fix` on the billing effects that ran out of tries: what it
// asks, what it runs on the deployment once confirmed, and what it says of
// a deployment that cannot run them again. The deployment is a stand-in
// for the `convex` CLI; the function it calls runs for real in
// test/convex-component/billing-pipeline.test.ts.

vi.mock('#hub/convex-cli', async original => ({ ...await original<typeof import('#hub/convex-cli')>(), runConvex: vi.fn() }))

const refusal = (details: Partial<ConstructorParameters<typeof ConvexCliError>[1]>, message = 'convex run exited with code 1') => new ConvexCliError(message, { code: 1, signal: null, timedOut: false, stderrTail: '', ...details })

/** What the deployment was asked to run, in order: the outbox read aside. */
let ran: string[][]
let lines: string[]
const print = (line: string) => void lines.push(line)

interface Deployment { failed: number, kinds?: Array<{ kind: string, errorCode?: string }>, retry?: () => void, wake?: () => void }

/** A deployment with `failed` effects out of tries, whose functions may refuse. */
function deployment({ failed, kinds, retry, wake }: Deployment) {
  let left = failed
  vi.mocked(runConvex).mockImplementation(async (_root, args) => {
    const answer = (value: unknown) => ({ stdout: JSON.stringify(value), stderr: '' })
    if (args.includes('--inline-query')) return answer({ count: left, ...(kinds ? { rows: kinds } : {}) })
    ran.push(args)
    if (!args.includes('pipeline:retryFailedEffects')) {
      wake?.()
      return answer(null)
    }
    retry?.()
    const { limit } = JSON.parse(args.at(-1)!) as { limit: number }
    const retried = Math.min(left, limit)
    left -= retried
    return answer({ retried, more: retried === limit })
  })
}

const fix = (confirm: (change: { description: string }) => Promise<boolean>, prod = false) => retryEffectsOnFix('/app', { prod, confirm, print })
const yes = vi.fn(async (_change: { description: string }) => true)

beforeEach(() => {
  ran = []
  lines = []
})
afterEach(() => {
  vi.clearAllMocks()
})

describe('doctor --fix on the billing effects that ran out of tries', () => {
  it('asks with the count and, on dev, the kinds, says what goes out, then puts them back in batches and wakes the runner', async () => {
    deployment({ failed: 230, kinds: [{ kind: 'order.paid', errorCode: 'unavailable/provider_refused' }, { kind: 'subscription.ended' }, { kind: 'order.paid', errorCode: 'unavailable/provider_refused' }] })
    expect(await fix(yes)).toBe('applied')
    expect(yes.mock.calls).toEqual([[{ description: 'Run again 230 billing effects that ran out of tries (2 order.paid (unavailable/provider_refused), 1 subscription.ended (unexpected)): the emails, gifts and `billing:event` hooks they still owe go out now.' }]])
    expect(ran).toEqual([
      ...Array.from({ length: 3 }, () => ['run', '--component', 'backend', 'pipeline:retryFailedEffects', '{"limit":100}']),
      ['run', 'backend:runBillingEffects'],
    ])
    expect(lines).toEqual([expect.stringContaining('billing effects run again: 230.')])
  })

  it('under --prod, counts them alone and runs every command there', async () => {
    deployment({ failed: 1 })
    expect(await fix(yes, true)).toBe('applied')
    expect(yes.mock.calls[0]![0].description).toMatch(/^Run again 1 billing effect that ran out of tries: the emails/)
    expect(vi.mocked(runConvex).mock.calls).toHaveLength(3)
    expect(vi.mocked(runConvex).mock.calls.every(([, args]) => args.includes('--prod'))).toBe(true)
  })

  it('changes nothing unconfirmed: without a terminal it says what it would do, and --yes does it', async () => {
    deployment({ failed: 2 })
    const asked = (confirmed: boolean) => changeConfirmation({ yes: confirmed, interactive: false, ask: async () => 'y', print })
    expect(await fix(asked(false))).toBe('declined')
    expect(ran).toEqual([])
    expect(lines).toEqual([expect.stringContaining('would run again 2 billing effects')])
    expect(await fix(asked(true))).toBe('applied')
    expect(ran).toHaveLength(2)
  })

  it('asks nothing when none failed, or the deployment cannot be read', async () => {
    deployment({ failed: 0 })
    expect(await fix(yes)).toBe('unchanged')
    vi.mocked(runConvex).mockRejectedValue(refusal({}))
    expect(await fix(yes)).toBe('skipped')
    expect(yes).not.toHaveBeenCalled()
  })

  it('tells a deployment whose backend has no such function to push first, and fails nothing', async () => {
    deployment({ failed: 3, retry: () => {
      throw refusal({ missingFunction: true })
    } })
    expect(await fix(yes)).toBe('skipped')
    expect(lines).toEqual([expect.stringMatching(/skipped: the deployment runs a backend that cannot run them again\. Push this version first \(npx nuxt-backend dev\)/)])
    // Nothing was put back, so nothing is woken.
    expect(ran).toHaveLength(1)
    const context = { rootDir: '/app', prod: true, interactive: false, confirm: yes, print, wants: () => true }
    expect(await RETRY_BILLING_EFFECTS.run(context)).toBeUndefined()
    expect(lines.at(-1)).toContain('npx nuxt-backend deploy')
  })

  it('wakes the runner on what was put back when a later batch is refused, and fails the repair', async () => {
    let calls = 0
    deployment({ failed: 150, retry: () => {
      if (++calls > 1) throw refusal({}, 'convex run exited with code 1: offline')
    } })
    const context = { rootDir: '/app', prod: false, interactive: true, confirm: yes, print, wants: () => true }
    expect(await RETRY_BILLING_EFFECTS.run(context)).toEqual({ failed: true })
    expect(ran.at(-1)).toEqual(['run', 'backend:runBillingEffects'])
    expect(lines[0]).toContain('failed: 100 of them were put back, then the deployment refused: convex run exited with code 1: offline')
  })

  it('says how to wake a runner that failed, and takes one still running past the wait as started', async () => {
    deployment({ failed: 1, wake: () => {
      throw refusal({ missingFunction: true })
    } })
    expect(await fix(yes, true)).toBe('failed')
    expect(lines[0]).toMatch(/put back: 1, but the runner failed: the deployment has no backend:runBillingEffects: .* `npx convex run --prod backend:runBillingEffects`\.$/)
    deployment({ failed: 1, wake: () => {
      throw refusal({ code: null, timedOut: true })
    } })
    expect(await fix(yes)).toBe('applied')
  })
})
