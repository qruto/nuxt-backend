/**
 * `billing check`'s run: the provider's catalog and webhook against
 * `billing.catalog.ts` and `billing.generated.ts`, read and never written.
 * It is doctor's billing checks, run by the diagnostics engine, beside what
 * `billing sync --dry-run` would change, on whichever of the four providers
 * `BILLING_PROVIDER` names. The developer MCP server's `billing_check` tool
 * answers it.
 */
import { diagnose, reportedFinding, type Finding } from '../../diagnostics/engine'
import { holdTarget, type Outcome, withContract } from '../contract'
import { type Failure, failureOf } from '../failure'
import { runBillingSync, type BillingSyncReport } from '../billing'
import { deploymentBackendEnvironment } from '../../env-push'
import type { Environment, SyncLogEntry } from './provider'

/** What `billing check` puts in its envelope's `data`. */
interface BillingCheckData {
  /** The billing environment read: the sandbox, or production; null when the plan could not be made. */
  environment: BillingSyncReport['environment'] | null
  /** Doctor's billing findings. */
  findings: Finding[]
  /** What `billing sync` would create (the webhook endpoint included), change, attach, detach or archive, and the drift it reports and leaves. */
  differences: SyncLogEntry[]
  /** What the plan warns of and the sync would leave as it is. */
  warnings: SyncLogEntry[]
  /** The webhook endpoint as the sync would leave it; null when the plan could not be made. */
  webhook: BillingSyncReport['webhook'] | null
}

/** A plan's entries that differ from the catalog: everything but what is there already. */
function differencesOf(report: BillingSyncReport | null): SyncLogEntry[] {
  return report?.log.filter(entry => entry.action.startsWith('would-') || entry.action === 'drift') ?? []
}

/** Each difference in a few words: `pro (would-create product)`. */
const described = (entries: readonly SyncLogEntry[]): string => entries.map(entry => `${entry.key} (${entry.action} ${entry.kind})`).join(', ')

/** The billing environment production is set to: the sandbox for a demo app's (`BACKEND_ENVIRONMENT=sandbox`), else the provider's production. */
async function productionEnvironment(rootDir: string): Promise<Environment> {
  return await deploymentBackendEnvironment(rootDir, { prod: true }) === 'sandbox' ? 'sandbox' : 'production'
}

/**
 * No endpoint at the deployment's URL, while the deployment holds a secret:
 * the sync makes none then without `--force`, so it is no difference of its.
 */
function missingEndpoint(webhook: BillingSyncReport['webhook'] | undefined): webhook is BillingSyncReport['webhook'] {
  return webhook?.action === 'skipped' && webhook.secret === 'kept'
}

/** What the plan finds wrong: that it could not be made (`unplanned`), what differs, and the endpoint that is missing. */
function planErrors(plan: BillingSyncReport | null, unplanned: Failure | null, syncCommand: string): Failure[] {
  const errors: Failure[] = unplanned ? [{ code: 'billing-unplanned', message: unplanned.message, fix: unplanned.fix ?? null, ...(unplanned.kind === 'unanswered' ? { kind: unplanned.kind } : {}) }] : []
  const differences = differencesOf(plan)
  if (differences.length) errors.push({ code: 'billing-differs', message: `The provider differs from the catalog: ${described(differences)}`, fix: syncCommand })
  if (missingEndpoint(plan?.webhook)) errors.push({ code: 'billing-endpoint', message: `The provider has no webhook endpoint at ${plan.webhook.url}, so no billing event reaches the deployment.`, fix: `${syncCommand} --force` })
  return errors
}

/**
 * Check billing on the dev deployment's provider, or production's with
 * `prod`: doctor's billing findings, and the plan `billing sync --dry-run`
 * makes. A finding that fails, a plan that cannot be made and anything
 * that differs are its errors.
 */
export async function billingCheck(rootDir: string, { prod }: { prod: boolean }) {
  const environment = prod ? await productionEnvironment(rootDir) : null
  const [diagnosis, sync] = await Promise.all([
    diagnose(rootDir, { prod, only: ['billing'] }),
    runBillingSync(rootDir, { dryRun: true, ...(environment ? { environment, production: true } : {}) }, { print: () => {} }).then(run => run.data, (error: unknown) => failureOf(error)),
  ])
  const findings = diagnosis.findings.map(reportedFinding)
  const failing = findings.filter(finding => finding.status === 'fail')
  const plan = 'code' in sync ? null : sync
  const differences = differencesOf(plan)
  const syncCommand = `npx nuxt-backend billing sync${prod ? ` --prod${environment === 'sandbox' ? ' --env sandbox' : ''} --yes` : ''}`
  return {
    deployment: diagnosis.report.deployment,
    data: { environment: plan?.environment ?? null, findings, differences, warnings: plan?.log.filter(entry => entry.action === 'warn') ?? [], webhook: plan?.webhook ?? null },
    errors: [
      ...failing.map((finding): Failure => ({ code: finding.id, message: finding.message, fix: finding.fix, docs: finding.docs })),
      ...planErrors(plan, 'code' in sync && !failing.length ? sync : null, syncCommand),
    ],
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
function formatBillingCheck({ data, errors, next }: Awaited<ReturnType<typeof billingCheck>>): string[] {
  const icon = { pass: '✓', warn: '⚠', fail: '✗' } as const
  const unplanned = errors.find(error => error.code === 'billing-unplanned')
  return [
    `billing check → ${data.environment ?? 'no plan'}`,
    ...data.findings.map(finding => `${icon[finding.status]} ${finding.title}: ${finding.message}`),
    ...[...data.differences, ...data.warnings].map(entry => `  ${entry.action.padEnd(12)} ${entry.kind.padEnd(8)} ${entry.key}${entry.note ? ` — ${entry.note}` : ''}`),
    ...data.webhook?.action === 'skipped' && data.webhook.secret === 'none' ? [`Webhook not checked${data.webhook.note ? `: ${data.webhook.note}` : ''}`] : [],
    ...unplanned ? [`✗ ${unplanned.message}`] : [],
    '',
    errors.length === 0 ? 'Billing matches the catalog.' : `Billing differs: ${errors.length} ${errors.length === 1 ? 'problem' : 'problems'}.`,
    ...next.map(command => `  → ${command}`),
  ]
}

export const billingCheckCommand = withContract('billing check', {
  sideEffects: ['reads only'],
  data: '`{ environment, findings, differences, warnings, webhook }`. `findings` are doctor\'s billing findings. `differences` are the entries of `billing sync --dry-run` that would change the provider (`would-*`), or that the sync reports and leaves alone (`drift`). `warnings` are its `warn` entries, and `webhook` is the endpoint as the sync would leave it',
  exitCodes: {
    0: 'the provider matches the catalog, and no billing finding failed',
    1: 'a billing finding failed, the provider differs from the catalog, the deployment has no webhook endpoint there, or the plan could not be made',
  },
}, {
  meta: { name: 'check', description: 'Compare the provider BILLING_PROVIDER names with billing.catalog.ts and billing.generated.ts: doctor\'s billing findings, and each product, price and webhook endpoint billing sync would create, change or archive, or reports as drift. Reads only, on every provider' },
  args: {
    prod: { type: 'boolean', description: 'Check production: its deployment, the billing environment that deployment is set to, and its webhook endpoint', default: false },
  },
  async run({ args, rootDir }): Promise<Outcome<BillingCheckData>> {
    if (args.prod) await holdTarget(rootDir, true)
    const checked = await billingCheck(rootDir, { prod: args.prod })
    return { ...checked, lines: formatBillingCheck(checked) }
  },
})
