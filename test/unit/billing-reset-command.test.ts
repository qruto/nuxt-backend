import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BillingSyncReport, BillingSyncRun } from '../../src/cli/billing'
import { refusal } from '../../src/cli/failure'
import { ended } from '../helpers/cli-outcome'

// `billing reset` (#173): start a dev deployment's billing over in the
// organization BILLING_ACCESS_TOKEN names now. It refuses anything but a dev
// deployment that bills in the sandbox, syncs the catalog before it clears
// anything, empties the customer links and subscriptions the backend keeps and
// the backend's entitlement cache, and queues the free plan again.

const deployment = vi.hoisted(() => ({ calls: [] as string[][], imported: [] as string[], failing: null as string | null }))
vi.mock('#hub/convex-cli', () => ({
  runConvex: vi.fn(async (_rootDir: string, args: string[]) => {
    deployment.calls.push(args)
    if (deployment.failing && args.includes(deployment.failing)) throw new Error(`convex ${args[0]} exited with code 1`)
    // What the reset imports: read while the file exists.
    if (args[0] === 'import') deployment.imported.push(readFileSync(args.at(-1)!, 'utf8'))
    return { stdout: 'null', stderr: '' }
  }),
}))

const { runBillingReset } = await import('../../src/cli/billing/reset')
const { COMMAND_CONTRACTS } = await import('../../src/cli/contract')
await import('../../src/cli/billing')

let rootDir: string
let lines: string[]

const ENV_VARS = ['BACKEND_ENVIRONMENT', 'CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'CONVEX_DEPLOYMENT', 'BILLING_ACCESS_TOKEN']

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'billing-reset-'))
  mkdirSync(join(rootDir, 'backend'))
  writeFileSync(join(rootDir, 'backend/billing.catalog.ts'), 'export default { plans: { free: { name: \'Free\', prices: { month: 0 } }, pro: { name: \'Pro\', prices: { month: 1000 } } } }\n')
  writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\n')
  deployment.calls.length = 0
  deployment.imported.length = 0
  deployment.failing = null
  lines = []
  for (const name of ENV_VARS) vi.stubEnv(name, undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(rootDir, { recursive: true, force: true })
})

/** What a sync that went ahead reports; `generated` is the id map's path when it rewrote it. */
function syncReport(generated: string | null = null): BillingSyncReport {
  return {
    environment: 'sandbox',
    log: [],
    generated,
    webhook: { url: null, action: 'skipped', secret: 'none' },
  }
}

function deps({ environment = null, sync = { data: syncReport(), errors: [] } }: { environment?: 'production' | 'sandbox' | 'development' | null, sync?: BillingSyncRun | Error } = {}) {
  return {
    sync: vi.fn(async () => {
      if (sync instanceof Error) throw sync
      return sync
    }),
    readEnvironment: vi.fn(async () => environment),
    print: (line: string) => lines.push(line),
  }
}

describe('billing reset — what it refuses', () => {
  it('refuses a deployment that bills in production, before it syncs or clears', async () => {
    const options = deps({ environment: 'production' })
    const { exitCode, errors } = await ended(runBillingReset(rootDir, options))
    expect(exitCode).toBe(2)
    expect(errors[0]!.message).toContain('bills in production')
    expect(options.sync).not.toHaveBeenCalled()
    expect(deployment.calls).toEqual([])
  })

  it('clears nothing when the sync is refused', async () => {
    const run = await ended(runBillingReset(rootDir, deps({ sync: refusal('BILLING_ACCESS_TOKEN is not set') })))
    expect(run).toMatchObject({ exitCode: 2, data: null, errors: [{ message: 'BILLING_ACCESS_TOKEN is not set' }] })
    expect(deployment.calls).toEqual([])
  })
})

describe('billing reset — the reset', () => {
  it('syncs the sandbox catalog, clears the tables in order, then queues the free plan', async () => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', 'dev:happy-otter-123|key')
    const options = deps({ environment: 'development' })
    const { exitCode, data } = await ended(runBillingReset(rootDir, options))
    expect(exitCode).toBe(0)
    expect(options.sync).toHaveBeenCalledWith(rootDir, { environment: 'sandbox', dryRun: false }, expect.objectContaining({ print: options.print }))
    expect(deployment.calls.map(args => args.slice(0, -1))).toEqual([
      ['import', '--component', 'backend', '--table', 'billingCustomers', '--replace', '--yes', '--format', 'jsonArray'],
      ['import', '--component', 'backend', '--table', 'billingSubscriptions', '--replace', '--yes', '--format', 'jsonArray'],
      ['import', '--component', 'backend', '--table', 'billingPlannedChanges', '--replace', '--yes', '--format', 'jsonArray'],
      ['run', '--component', 'backend', 'billing:clear'],
      ['import', '--component', 'backend', '--table', 'billingCreditGrants', '--replace', '--yes', '--format', 'jsonArray'],
      ['import', '--component', 'backend', '--table', 'billingOwnedPacks', '--replace', '--yes', '--format', 'jsonArray'],
      ['run', 'backend:startFreePlan'],
    ])
    expect(deployment.calls.at(-1)!.at(-1)).toBe('{}')
    // An empty file replaces each table: nothing is imported.
    expect(deployment.imported.map(text => JSON.parse(text))).toEqual([[], [], [], [], []])
    expect(data).toEqual({
      sync: syncReport(),
      cleared: [
        { component: 'backend', table: 'billingCustomers', status: 'cleared' },
        { component: 'backend', table: 'billingSubscriptions', status: 'cleared' },
        { component: 'backend', table: 'billingPlannedChanges', status: 'cleared' },
        { component: 'backend', table: 'billingEntitlements', status: 'cleared' },
        { component: 'backend', table: 'billingCreditGrants', status: 'cleared' },
        { component: 'backend', table: 'billingOwnedPacks', status: 'cleared' },
      ],
      freePlan: { status: 'queued' },
    })
    expect(lines).toContain('[nuxt-backend] Cleared backend:billingCustomers.')
  })

  it('pushes a rewritten id map before the free plan starts, so the new organization\'s free product is subscribed', async () => {
    const { exitCode } = await ended(runBillingReset(rootDir, deps({ sync: { data: syncReport(join(rootDir, 'backend/billing.generated.ts')), errors: [] } })))
    expect(exitCode).toBe(0)
    expect(deployment.calls.at(-1)).toEqual(['run', '--push', '--typecheck', 'disable', 'backend:startFreePlan', '{}'])
  })

  it('starts no free plan for a catalog without one', async () => {
    writeFileSync(join(rootDir, 'backend/billing.catalog.ts'), 'export default { plans: { pro: { name: \'Pro\', prices: { month: 1000 } } } }\n')
    const { exitCode, data } = await ended(runBillingReset(rootDir, deps()))
    expect(exitCode).toBe(0)
    expect(data!.freePlan).toEqual({ status: 'skipped', note: 'the catalog has no free plan' })
    expect(deployment.calls.some(args => args.includes('backend:startFreePlan'))).toBe(false)
  })

  it('stops at a table it cannot clear, and starts no free plan over half-cleared data', async () => {
    deployment.failing = 'billingSubscriptions'
    const { exitCode, data } = await ended(runBillingReset(rootDir, deps()))
    expect(exitCode).toBe(1)
    expect(data!.cleared.map(entry => entry.status)).toEqual(['cleared', 'failed', 'skipped', 'skipped', 'skipped', 'skipped'])
    expect(data!.cleared[1]!.note).toContain('backend:billingSubscriptions could not be cleared')
    expect(data!.freePlan).toEqual({ status: 'skipped', note: 'the billing data was not cleared' })
    expect(deployment.calls.some(args => args.includes('billing:clear') || args.includes('backend:startFreePlan'))).toBe(false)
  })

  it('fails with the command to run when the free plan cannot be queued, and with the sync\'s own failure', async () => {
    deployment.failing = 'backend:startFreePlan'
    const failed = await ended(runBillingReset(rootDir, deps()))
    expect(failed.exitCode).toBe(1)
    expect(failed.data!.freePlan.note).toContain('npx convex run backend:startFreePlan \'{}\'')
    deployment.failing = null
    const unstored = await ended(runBillingReset(rootDir, deps({ sync: { data: syncReport(), errors: [{ code: 'billing-webhook-secret', message: 'not stored' }] } })))
    expect(unstored.exitCode).toBe(1)
    expect(unstored.data!.freePlan.status).toBe('queued')
  })
})

describe('billing reset — its contract', () => {
  it('plans the sync, the clear and the free plan on a dry run, and writes none', async () => {
    const options = deps()
    const { exitCode, data } = await ended(runBillingReset(rootDir, { ...options, dryRun: true }))
    expect(exitCode).toBe(0)
    expect(options.sync).toHaveBeenCalledWith(rootDir, { environment: 'sandbox', dryRun: true }, expect.anything())
    expect(data).toMatchObject({ cleared: Array.from({ length: 6 }, () => ({ status: 'planned' })), freePlan: { status: 'planned' } })
    expect(lines.join('\n')).toContain('Would clear backend:billingCustomers')
    expect(deployment.calls).toEqual([])
  })

  it('writes the dev deployment, never production', () => {
    const contract = COMMAND_CONTRACTS.get('billing reset')!
    expect(contract.sideEffects).toContain('writes the dev deployment')
    expect(contract.sideEffects).not.toContain('writes production')
    expect(contract.byFlag).toBeUndefined()
  })
})
