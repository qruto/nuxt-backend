import { runCommand } from 'citty'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BillingSyncReport } from '../../src/cli/billing'
import { billing } from '../../src/cli/billing/command'
import { billingCheck } from '../../src/cli/billing/check'
import { COMMAND_CONTRACTS, schemaUrl } from '../../src/cli/contract'
import type { Diagnosis } from '../../src/diagnostics/engine'
import { finding } from '../../src/diagnostics/findings'
import type { PreflightFinding } from '../../src/diagnostics/preflight'

// `billing check`'s run, which the MCP server's `billing_check` tool
// answers: doctor's billing findings from the engine, beside the plan
// `billing sync --dry-run` makes. Both are stand-ins here; the check reads
// what each answers, and asks for billing's checks alone.

const engine = vi.hoisted(() => ({ findings: [] as PreflightFinding[], scopes: [] as unknown[] }))
const sync = vi.hoisted(() => ({ result: null as null | { exitCode: 0 | 1, report: BillingSyncReport | null, refusal?: string }, options: [] as unknown[] }))

vi.mock('../../src/diagnostics/engine', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/diagnostics/engine')>(),
  diagnose: vi.fn(async (_rootDir: string, scope: unknown): Promise<Diagnosis> => {
    engine.scopes.push(scope)
    return {
      findings: engine.findings,
      report: { deployment: { kind: 'cloud-dev', id: 'dev:happy-otter-123' }, status: 'ok', capabilities: [], summary: '' },
      project: { package: null, installed: '0.7.0', backend: null },
    }
  }),
}))

vi.mock('../../src/cli/billing', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/cli/billing')>(),
  runBillingSync: vi.fn(async (_rootDir: string, options: unknown) => {
    sync.options.push(options)
    return sync.result!
  }),
}))

/** A dry run's report with these log entries. */
function planned(log: BillingSyncReport['log']): { exitCode: 0, report: BillingSyncReport } {
  return { exitCode: 0, report: { environment: 'sandbox', dryRun: true, deployment: null, log, generated: null, webhook: { url: 'https://happy-otter-123.convex.site/billing/events', action: 'exists', secret: 'none' } } }
}

afterEach(() => {
  engine.findings = []
  engine.scopes = []
  sync.options = []
  process.exitCode = undefined
  vi.restoreAllMocks()
})

describe('billing check', () => {
  it('passes when the findings pass and the provider holds the catalog, reading billing alone and writing nothing', async () => {
    engine.findings = [finding('billing-access', 'pass', 'BILLING_ACCESS_TOKEN is set')]
    sync.result = planned([{ action: 'exists', kind: 'product', key: 'pro', id: 'prod_1' }, { action: 'exists', kind: 'webhook', key: 'billing' }])
    const result = await billingCheck('/app', { prod: false })
    expect(result).toMatchObject({ schema: schemaUrl('billing check'), command: 'billing check', ok: true, dryRun: false, deployment: { kind: 'cloud-dev' }, errors: [], next: [] })
    expect(result.data).toMatchObject({ environment: 'sandbox', differences: [], findings: [{ id: 'billing-access', status: 'pass' }] })
    expect(engine.scopes).toEqual([{ prod: false, only: ['billing'] }])
    expect(sync.options).toEqual([{ dryRun: true }])
  })

  it('fails on what the sync would change and the drift it leaves, naming billing sync next', async () => {
    sync.result = planned([
      { action: 'would-create', kind: 'product', key: 'studio' },
      { action: 'exists', kind: 'product', key: 'pro', id: 'prod_1' },
      { action: 'drift', kind: 'product', key: 'legacy', id: 'prod_0' },
      { action: 'would-create', kind: 'webhook', key: 'billing' },
    ])
    const result = await billingCheck('/app', { prod: true })
    expect(result.ok).toBe(false)
    expect(result.data.differences.map(entry => entry.key)).toEqual(['studio', 'legacy', 'billing'])
    expect(result.errors).toEqual([{ code: 'billing-differs', message: 'The provider differs from the catalog: studio (would-create product), legacy (drift product), billing (would-create webhook)', fix: 'npx nuxt-backend billing sync --env production', docs: 'https://nuxt-backend.dev/docs/reference/cli#billing-check' }])
    expect(result.next).toEqual(['npx nuxt-backend billing sync --env production'])
    expect(sync.options).toEqual([{ dryRun: true, environment: 'production' }])
  })

  it('names drift alone as a difference that billing sync leaves, with no sync to run', async () => {
    sync.result = planned([{ action: 'drift', kind: 'meter', key: 'old-meter', id: 'm_1' }])
    const result = await billingCheck('/app', { prod: false })
    expect(result).toMatchObject({ ok: false, errors: [{ code: 'billing-differs' }], next: [] })
  })

  it('fails with each failing finding, and says why the plan could not be made only when no finding does', async () => {
    engine.findings = [finding('billing-access', 'fail', 'BILLING_ACCESS_TOKEN is not set')]
    sync.result = { exitCode: 1, report: null, refusal: 'No BILLING_ACCESS_TOKEN.' }
    const unset = await billingCheck('/app', { prod: false })
    expect(unset.errors.map(error => error.code)).toEqual(['billing-access'])
    expect(unset.data).toMatchObject({ environment: null, webhook: null, differences: [] })

    engine.findings = []
    const refused = await billingCheck('/app', { prod: false })
    expect(refused.errors).toEqual([{ code: 'billing-unplanned', message: 'No BILLING_ACCESS_TOKEN.', fix: null, docs: 'https://nuxt-backend.dev/docs/reference/cli#billing-check' }])
  })
})

describe('npx nuxt-backend billing check', () => {
  /** Run the command, with stdout kept. */
  async function run(...rawArgs: string[]): Promise<string> {
    const out: string[] = []
    vi.spyOn(console, 'log').mockImplementation(line => void out.push(String(line)))
    await runCommand(billing, { rawArgs: ['check', '--cwd', '/app', ...rawArgs] })
    return out.join('\n')
  }

  it('is a billing subcommand that reads only, and prints the envelope under --json', async () => {
    expect(COMMAND_CONTRACTS.get('billing check')?.sideEffects).toEqual(['reads only'])
    sync.result = planned([{ action: 'exists', kind: 'product', key: 'pro', id: 'prod_1' }])
    const printed = JSON.parse(await run('--json'))
    expect(printed).toMatchObject({ command: 'billing check', ok: true, data: { environment: 'sandbox', differences: [] } })
    expect(process.exitCode).toBeUndefined()
  })

  it('exits 1 when the provider differs, and at a terminal names each difference and what to run', async () => {
    sync.result = planned([{ action: 'would-update', kind: 'webhook', key: 'https://happy-otter-123.convex.site/billing/events', id: 'we_1', note: 'turned off at the provider, so it receives nothing' }])
    const printed = await run()
    expect(process.exitCode).toBe(1)
    expect(printed).toContain('would-update webhook  https://happy-otter-123.convex.site/billing/events — turned off at the provider')
    expect(printed).toContain('→ npx nuxt-backend billing sync')
    expect(sync.options).toEqual([{ dryRun: true }])
  })
})
