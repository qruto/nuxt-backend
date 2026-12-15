/**
 * `billing check`'s run: the provider's catalog and webhook against
 * `billing.catalog.ts` and `billing.generated.ts`, read and never written.
 * It is doctor's billing checks, run by the diagnostics engine, beside what
 * `billing sync --dry-run` would change, on whichever of the four providers
 * `BILLING_PROVIDER` names. The developer MCP server's `billing_check` tool
 * answers it.
 */
import { diagnose, reportedFinding, type Finding } from '../../diagnostics/engine'
import { type Outcome, withContract } from '../contract'
import { type Failure, failureOf, refusal } from '../failure'
import { targetKeyRefusal } from '../target'
import { runBillingSync, type BillingSyncReport } from '../billing'
import type { SyncLogEntry } from './provider'

/** What `billing check` puts in its envelope's `data`. */
export interface BillingCheckData {
  /** The billing environment read: the sandbox, or production; null when the plan could not be made. */
  environment: BillingSyncReport['environment'] | null
  /** Doctor's billing findings. */
  findings: Finding[]
  /** What `billing sync` would create (the webhook endpoint included), change, attach, detach or archive, and the drift it reports and leaves. */
  differences: SyncLogEntry[]
  /** The webhook endpoint as the sync would leave it; null when the plan could not be made. */
  webhook: BillingSyncReport['webhook'] | null
}

/** A plan's entries that differ from the catalog: everything but what is there already. */
function differencesOf(report: BillingSyncReport | null): SyncLogEntry[] {
  return report?.log.filter(entry => entry.action.startsWith('would-') || entry.action === 'drift') ?? []
}

/** Each difference in a few words: `pro (would-create product)`. */
const described = (entries: readonly SyncLogEntry[]): string => entries.map(entry => `${entry.key} (${entry.action} ${entry.kind})`).join(', ')

/**
 * Check billing on the dev deployment's provider, or production's with
 * `prod`: doctor's billing findings, and the plan `billing sync --dry-run`
 * makes. A finding that fails, a plan that cannot be made and anything
 * that differs are its errors.
 */
export async function billingCheck(rootDir: string, { prod }: { prod: boolean }) {
  const [diagnosis, sync] = await Promise.all([
    diagnose(rootDir, { prod, only: ['billing'] }),
    runBillingSync(rootDir, { dryRun: true, ...(prod ? { environment: 'production' } : {}) }, { print: () => {} }).then(run => run.data, (error: unknown) => failureOf(error)),
  ])
  const findings = diagnosis.findings.map(reportedFinding)
  const failing = findings.filter(finding => finding.status === 'fail')
  const plan = 'code' in sync ? null : sync
  const differences = differencesOf(plan)
  const syncCommand = `npx nuxt-backend billing sync${prod ? ' --env production --yes' : ''}`
  const errors: Failure[] = failing.map(finding => ({ code: finding.id, message: finding.message, fix: finding.fix, docs: finding.docs }))
  if ('code' in sync && !failing.length) errors.push({ code: 'billing-unplanned', message: sync.message, fix: sync.fix ?? null, ...(sync.kind === 'unanswered' ? { kind: sync.kind } : {}) })
  if (differences.length) errors.push({ code: 'billing-differs', message: `The provider differs from the catalog: ${described(differences)}`, fix: syncCommand })
  return {
    deployment: diagnosis.report.deployment,
    data: { environment: plan?.environment ?? null, findings, differences, webhook: plan?.webhook ?? null },
    errors,
    next: [
      ...failing.some(finding => finding.fixable) ? [`npx nuxt-backend doctor --fix --only billing${prod ? ' --prod --yes' : ''}`] : [],
      ...differences.some(entry => entry.action !== 'drift') ? [syncCommand] : [],
    ],
  }
}

/**
 * The lines `billing check` prints at a terminal: each billing finding,
 * each difference, then what to run next, or that billing matches.
 */
export function formatBillingCheck({ data, errors, next }: Awaited<ReturnType<typeof billingCheck>>): string[] {
  const icon = { pass: '✓', warn: '⚠', fail: '✗' } as const
  const unplanned = errors.find(error => error.code === 'billing-unplanned')
  return [
    `billing check → ${data.environment ?? 'no plan'}`,
    ...data.findings.map(finding => `${icon[finding.status]} ${finding.title}: ${finding.message}`),
    ...data.differences.map(entry => `  ${entry.action.padEnd(12)} ${entry.kind.padEnd(8)} ${entry.key}${entry.note ? ` — ${entry.note}` : ''}`),
    ...unplanned ? [`✗ ${unplanned.message}`] : [],
    '',
    errors.length === 0 ? 'Billing matches the catalog.' : `Billing differs: ${errors.length} ${errors.length === 1 ? 'problem' : 'problems'}.`,
    ...next.map(command => `  → ${command}`),
  ]
}

export const billingCheckCommand = withContract('billing check', {
  sideEffects: ['reads only'],
  data: '`{ environment, findings, differences, webhook }`: `findings` are doctor\'s billing findings, `differences` the entries of `billing sync --dry-run` that would change the provider (`would-*`) or that it reports and leaves (`drift`), and `webhook` the endpoint as the sync would leave it',
  exitCodes: {
    0: 'the provider matches the catalog, and no billing finding failed',
    1: 'a billing finding failed, the provider differs from the catalog, or the plan could not be made',
  },
}, {
  meta: { name: 'check', description: 'Compare the provider BILLING_PROVIDER names with billing.catalog.ts and billing.generated.ts: doctor\'s billing findings, and each product, price and webhook endpoint billing sync would create, change or archive, or reports as drift. Reads only, on every provider' },
  args: {
    prod: { type: 'boolean', description: 'Check production: its provider environment, deployment and webhook endpoint', default: false },
  },
  async run({ args, rootDir }): Promise<Outcome<BillingCheckData>> {
    const refused = args.prod && targetKeyRefusal(rootDir, true)
    if (refused) throw refusal(refused)
    const checked = await billingCheck(rootDir, { prod: args.prod })
    return { ...checked, lines: formatBillingCheck(checked) }
  },
})
