/**
 * `billing check`'s run: the provider's catalog and webhook against
 * `billing.catalog.ts` and `billing.generated.ts`, read and never written.
 * It is doctor's billing checks, run by the diagnostics engine, beside what
 * `billing sync --dry-run` would change, on whichever of the four providers
 * `BILLING_PROVIDER` names. The developer MCP server's `billing_check` tool
 * answers it.
 */
import { diagnose, reportedFinding, type Finding } from '../../diagnostics/engine'
import { envelope, type Envelope, type EnvelopeError } from '../contract'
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

/** Where `billing check` is explained, which its own errors link. */
const CHECK_DOCS = 'https://nuxt-backend.dev/docs/reference/cli#billing-check'

/** A plan's entries that differ from the catalog: everything but what is there already. */
function differencesOf(report: BillingSyncReport | null): SyncLogEntry[] {
  return report?.log.filter(entry => entry.action.startsWith('would-') || entry.action === 'drift') ?? []
}

/** Each difference in a few words: `pro (would-create product)`. */
const described = (entries: readonly SyncLogEntry[]): string => entries.map(entry => `${entry.key} (${entry.action} ${entry.kind})`).join(', ')

/**
 * Check billing on the dev deployment's provider, or production's with
 * `prod`: doctor's billing findings, and the plan `billing sync --dry-run`
 * makes. `ok` is false when a finding fails, the plan cannot be made, or
 * anything differs.
 */
export async function billingCheck(rootDir: string, { prod }: { prod: boolean }): Promise<Envelope<BillingCheckData>> {
  const [diagnosis, sync] = await Promise.all([
    diagnose(rootDir, { prod, only: ['billing'] }),
    runBillingSync(rootDir, { dryRun: true, ...(prod ? { environment: 'production' } : {}) }, { print: () => {} }),
  ])
  const findings = diagnosis.findings.map(reportedFinding)
  const failing = findings.filter(finding => finding.status === 'fail')
  const differences = differencesOf(sync.report)
  const syncCommand = `npx nuxt-backend billing sync${prod ? ' --env production' : ''}`
  const errors: EnvelopeError[] = failing.map(finding => ({ code: finding.id, message: finding.message, fix: finding.fix, docs: finding.docs }))
  if (!sync.report && !failing.length) errors.push({ code: 'billing-unplanned', message: sync.refusal ?? 'billing sync --dry-run could not plan', fix: null, docs: CHECK_DOCS })
  if (differences.length) errors.push({ code: 'billing-differs', message: `The provider differs from the catalog: ${described(differences)}`, fix: syncCommand, docs: CHECK_DOCS })
  return envelope('billing check', {
    dryRun: false,
    deployment: diagnosis.report.deployment,
    data: { environment: sync.report?.environment ?? null, findings, differences, webhook: sync.report?.webhook ?? null },
    errors,
    next: [
      ...failing.some(finding => finding.fixable) ? [`npx nuxt-backend doctor --fix --only billing${prod ? ' --prod --yes' : ''}`] : [],
      ...differences.some(entry => entry.action !== 'drift') ? [syncCommand] : [],
    ],
  })
}
