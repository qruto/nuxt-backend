import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runConvex } from '../../convex-cli'
import { freePlanOf } from '../../convex/billing/catalog'
import type { Stage } from '../../convex/core/environment'
import { deploymentBackendEnvironment } from '../../env-push'
import type { BillingSyncCommandOptions, BillingSyncDeps, BillingSyncReport, BillingSyncRun } from '../billing'
import { type Failure, refusal } from '../failure'
import { loadCatalog } from './doctor'

// `billing reset`: start a dev deployment's billing over in the organization
// BILLING_ACCESS_TOKEN names now. The backend links each billing entity to
// its customer once, so after the token moves to another organization (a new
// sandbox) the provider refuses every call that names a linked customer until
// its link is gone. The reset syncs the catalog first, so a sync that is
// refused leaves everything as it was; then it clears the customer links,
// the subscriptions, the entitlements and the credit grants, and puts every
// billing entity back on the free plan, in the new organization.

/** What the reset clears: the customer links, the subscriptions and the plan changes the backend keeps, then the entitlements with their balances, and the grants that filled those: one left would keep its month's credits from being granted again. The packs bought for good go too: their orders were the old organization's. */
const RESET_TABLES = [
  { component: 'backend', table: 'billingCustomers' },
  { component: 'backend', table: 'billingSubscriptions' },
  { component: 'backend', table: 'billingPlannedChanges' },
  { component: 'backend', table: 'billingEntitlements' },
  { component: 'backend', table: 'billingCreditGrants' },
  { component: 'backend', table: 'billingOwnedPacks' },
] as const

/** What `billing reset` did, or would do. */
export interface BillingResetReport {
  /** What the catalog sync did, as `billing sync` reports it. */
  sync: BillingSyncReport
  /** Each table, in order: cleared (planned under `--dry-run`), failed (and nothing after it was tried), or not reached. */
  cleared: Array<{ component: string, table: string, status: 'cleared' | 'planned' | 'failed' | 'skipped', note?: string }>
  /** `backend:startFreePlan` for every billing entity: queued, skipped without a free plan or after a failed clear, or failed. */
  freePlan: { status: 'queued' | 'planned' | 'skipped' | 'failed', note?: string }
}

export interface BillingResetDeps {
  /** `billing sync` as data: the reset runs it for the sandbox. */
  sync: (rootDir: string, options: BillingSyncCommandOptions, deps: BillingSyncDeps) => Promise<BillingSyncRun>
  /** Reads the `BACKEND_ENVIRONMENT` of the deployment the Convex CLI will write: `null` when unset or unreadable. */
  readEnvironment?: (rootDir: string) => Promise<Stage | null>
  /** Plan the sync, and clear and queue nothing. */
  dryRun?: boolean
  print?: (line: string) => void
}

/** Empty one table: the entitlement cache through its own mutation, a record table through `convex import --replace` of an empty file. */
async function clearTable(rootDir: string, empty: string, { component, table }: { component: string, table: string }): Promise<void> {
  if (table === 'billingEntitlements') {
    await runConvex(rootDir, ['run', '--component', 'backend', 'billing:clear', '{}'])
    return
  }
  await runConvex(rootDir, ['import', '--component', component, '--table', table, '--replace', '--yes', '--format', 'jsonArray', empty], { timeout: 120_000 })
}

/** Clear {@link RESET_TABLES} in order, stopping at the first that fails. */
async function clearTables(rootDir: string, print: (line: string) => void): Promise<BillingResetReport['cleared']> {
  const dir = mkdtempSync(join(tmpdir(), 'nuxt-backend-billing-reset-'))
  const empty = join(dir, 'empty.json')
  writeFileSync(empty, '[]\n')
  const cleared: BillingResetReport['cleared'] = []
  try {
    for (const target of RESET_TABLES) {
      if (cleared.some(entry => entry.status === 'failed')) {
        cleared.push({ ...target, status: 'skipped' })
        continue
      }
      try {
        await clearTable(rootDir, empty, target)
        print(`[nuxt-backend] Cleared ${target.component}:${target.table}.`)
        cleared.push({ ...target, status: 'cleared' })
      }
      catch (error) {
        const note = `${target.component}:${target.table} could not be cleared (${error instanceof Error ? error.message : String(error)}). Run billing reset again once the deployment answers.`
        print(`[nuxt-backend] ${note}`)
        cleared.push({ ...target, status: 'failed', note })
      }
    }
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
  return cleared
}

/**
 * Put every billing entity back on the free plan (`backend:startFreePlan
 * '{}'`), in the organization the catalog was just synced to. A rewritten id
 * map is pushed first: the deployment subscribes the free product the map it
 * runs names.
 */
async function startFreePlan(rootDir: string, { push, dryRun }: { push: boolean, dryRun: boolean }, print: (line: string) => void): Promise<BillingResetReport['freePlan']> {
  const catalog = (await loadCatalog(rootDir).catch(() => null))?.catalog
  if (!catalog || !freePlanOf(catalog)) return { status: 'skipped', note: 'the catalog has no free plan' }
  if (dryRun) return { status: 'planned' }
  const startFreePlan = 'backend:startFreePlan'
  try {
    await runConvex(rootDir, ['run', ...push ? ['--push', '--typecheck', 'disable'] : [], startFreePlan, '{}'], { timeout: 120_000 })
    print(`[nuxt-backend] Queued the free plan for every billing entity (${startFreePlan}${push ? ', after pushing the new id map' : ''}).`)
    return { status: 'queued' }
  }
  catch (error) {
    const note = `${startFreePlan} failed (${error instanceof Error ? error.message : String(error)}). Run it once that is fixed: npx convex run${push ? ' --push' : ''} ${startFreePlan} '{}'`
    print(`[nuxt-backend] ${note}`)
    return { status: 'failed', note }
  }
}

/** What a reset left undone: the sync's own errors, the first table it could not clear, the free plan it could not queue. */
function resetErrors({ cleared, freePlan }: BillingResetReport): Failure[] {
  return [
    ...cleared.filter(entry => entry.status === 'failed').map(entry => ({ code: 'clear-failed', message: entry.note!, fix: 'npx nuxt-backend billing reset' })),
    ...freePlan.status === 'failed' ? [{ code: 'free-plan-failed', message: freePlan.note! }] : [],
  ]
}

/**
 * `billing reset`, as data: refuse anything but a dev deployment that bills
 * in the sandbox, sync the catalog, clear {@link RESET_TABLES}, and queue the
 * free plan for every billing entity.
 */
export async function runBillingReset(rootDir: string, deps: BillingResetDeps): Promise<{ data: BillingResetReport, errors: Failure[] }> {
  const print = deps.print ?? (line => console.log(line))
  const dryRun = deps.dryRun === true
  // The runner holds the command to a dev deployment; one may still be set to bill in production.
  if (await (deps.readEnvironment ?? (dir => deploymentBackendEnvironment(dir)))(rootDir) === 'production') {
    throw refusal('the deployment bills in production (its BACKEND_ENVIRONMENT is production). It clears a dev deployment that bills in the sandbox only; on production, point BILLING_ACCESS_TOKEN back at the organization the billing data came from.')
  }

  // The catalog first: a sync that is refused (no token, no catalog) throws, and clears nothing.
  const synced = await deps.sync(rootDir, { environment: 'sandbox', dryRun }, { print })
  const cleared = dryRun ? RESET_TABLES.map(table => ({ ...table, status: 'planned' as const })) : await clearTables(rootDir, print)
  const freePlan = cleared.every(entry => entry.status === 'cleared' || entry.status === 'planned')
    ? await startFreePlan(rootDir, { push: synced.data.generated !== null, dryRun }, print)
    : { status: 'skipped' as const, note: 'the billing data was not cleared' }
  if (dryRun) print(`[nuxt-backend] Would clear ${RESET_TABLES.map(({ component, table }) => `${component}:${table}`).join(', ')}${freePlan.status === 'planned' ? ', then queue the free plan for every billing entity' : ''}.`)
  const data = { sync: synced.data, cleared, freePlan }
  return { data, errors: [...synced.errors, ...resetErrors(data)] }
}
