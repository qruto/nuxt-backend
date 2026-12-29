import { readEnvFiles } from '../deployment'
import { probeWebhookRoute } from '../diagnostics/checks/webhooks'
import { loadCatalog } from './billing/doctor'
import { polarProvider } from './billing/provider'
import { readSyncDeployment, planWebhook } from './billing/deployment'
import { billingProviderTarget, isPolarTarget } from './billing/target'
import {
  applyProviderChanges,
  planEndpointChanges,
  planSettingChanges,
  readProviderAccount,
  readProviderEndpoint,
  type ProviderChange,
} from './billing/settings'
import type { InboundSyncReport } from '../convex/email/inbound/index'
import { Interrupted } from './failure'
import { emailSyncLines, inboundSyncLines, runEmailSync, runEmailSyncCommand, runInboundSync, type EmailSyncReport } from './email'

/**
 * `doctor --fix`'s provider half: the billing settings the warn-only
 * findings recommend, and the webhook endpoints of both providers. It names
 * every change, makes one only once it is confirmed, and re-enables an
 * endpoint only after its route on the deployment answers the probe, so an
 * endpoint is never turned back on into the same failure.
 */

/** How a change is confirmed: a person at a terminal, `--yes`, or nobody (listed and skipped). */
export type ConfirmChange = (change: { description: string }) => Promise<boolean>

/** What the provider step did, for `--json` and the tests. */
export interface ProviderFixReport {
  applied: string[]
  skipped: string[]
  /** An endpoint turned back on: deliveries the provider held back may be replayed. */
  reenabled: Array<'billing' | 'email'>
  /** The providers that refused a change: its line says why. */
  failed: Array<'billing' | 'email'>
}

/** Where deliveries held back while an endpoint was off are replayed from. */
const REPLAY_HINT = 'Replay what the provider held back while it was off: the admin console\'s Webhooks tab, https://nuxt-backend.dev/docs/ship/security/webhooks#replay-a-delivery.'

export interface ProviderFixDeps {
  probe?: typeof probeWebhookRoute
  emailSync?: typeof runEmailSync
}

/**
 * What the billing provider holds, read with the token visible here: `null`
 * without a catalog or a token, and on Stripe, Dodo and Creem, which have
 * none of these settings. A key whose provider can't be told is sent to none.
 */
async function readBilling(rootDir: string, prod: boolean, print: (line: string) => void) {
  const catalog = (await loadCatalog(rootDir).catch(() => null))?.catalog
  const env = { ...readEnvFiles(rootDir), ...process.env } as Record<string, string | undefined>
  if (!catalog || !(prod ? process.env : env).BILLING_ACCESS_TOKEN) return null
  const deployment = await readSyncDeployment(rootDir, prod)
  const target = await billingProviderTarget(env, prod, async () => deployment.billingProvider)
  if (target && 'unsettled' in target) print(`[nuxt-backend] doctor --fix: the billing provider's settings are left alone. ${target.unsettled}`)
  if (!isPolarTarget(target)) return null
  if (!prod && target.environment === 'production') {
    print('[nuxt-backend] doctor --fix: the billing provider\'s settings are left alone. BACKEND_ENVIRONMENT is production here, so they are production\'s: change them with `npx nuxt-backend doctor --fix --prod --yes`.')
    return null
  }
  const provider = polarProvider(target)
  const plan = planWebhook(undefined, { prod, deployment, env: prod ? process.env : env })
  const [account, endpoint] = await Promise.all([readProviderAccount(provider), 'url' in plan ? readProviderEndpoint(provider, plan.url) : null])
  return { catalog, provider, account, endpoint }
}

/** The changes a person confirmed; the rest are recorded as skipped. */
async function confirmed(changes: readonly ProviderChange[], confirm: ConfirmChange, report: ProviderFixReport): Promise<ProviderChange[]> {
  const kept: ProviderChange[] = []
  for (const change of changes) {
    if (await confirm(change)) kept.push(change)
    else report.skipped.push(change.key)
  }
  return kept
}

/** The billing half: the organization's settings and the deployment's endpoint, each change confirmed. */
async function fixBilling(rootDir: string, { prod, confirm, print, report, probe }: { prod: boolean, confirm: ConfirmChange, print: (line: string) => void, report: ProviderFixReport, probe: typeof probeWebhookRoute }): Promise<void> {
  const read = await readBilling(rootDir, prod, print)
  if (!read) return
  const { catalog, provider, account, endpoint } = read
  const off = endpoint !== null && !endpoint.enabled
  const routeHealthy = !off || (await probe(endpoint.url)).state === 'mounted'
  if (!routeHealthy) {
    print(`[nuxt-backend] doctor --fix: the billing webhook endpoint stays off: its route does not answer the probe yet. Fix the route (doctor's billing-webhook-route), then run doctor --fix again.`)
  }
  const changes: ProviderChange[] = [
    ...account ? planSettingChanges(catalog, account) : [],
    ...endpoint ? planEndpointChanges(endpoint, { routeHealthy }) : [],
  ]
  const accepted = await confirmed(changes, confirm, report)
  const ofEndpoint = (change: ProviderChange) => change.key === 'webhook-enabled' || change.key === 'webhook-events'
  // Two writes at the provider, each named once it is made: the second may be refused.
  for (const made of [accepted.filter(change => !ofEndpoint(change)), accepted.filter(ofEndpoint)]) {
    await applyProviderChanges(provider, endpoint, made)
    for (const change of made) {
      report.applied.push(change.key)
      print(`[nuxt-backend] doctor --fix: billing provider: ${change.description}`)
    }
  }
  if (accepted.some(change => change.key === 'webhook-enabled')) {
    report.reenabled.push('billing')
    print(`[nuxt-backend] ${REPLAY_HINT}`)
  }
}

/**
 * The email half: the webhook back on, once its route answers the probe,
 * and nothing else. Its events and what `backend/backend.ts` declares are
 * `email sync`'s, a step of `doctor --fix` confirmed on its own, so a sync
 * declined there is not made here. A deployment still on a backend from
 * before that runs the whole sync with `enableWebhook`, its read logging
 * every declared object where the switch alone logs none: the question
 * then names what that sync would change too.
 */
async function fixEmail(rootDir: string, { prod, confirm, print, report, probe, emailSync }: { prod: boolean, confirm: ConfirmChange, print: (line: string) => void, report: ProviderFixReport, probe: typeof probeWebhookRoute, emailSync: typeof runEmailSync }): Promise<void> {
  const read = await emailSync(rootDir, { prod, dryRun: true, enableWebhook: true }).catch(() => null)
  const url = read?.webhook.url
  if (!read || !url || read.webhook.enabled !== false) return
  if ((await probe(url)).state !== 'mounted') {
    print('[nuxt-backend] doctor --fix: the email webhook stays off: its route does not answer the probe yet. Fix the route (doctor\'s email-webhook-route), then run doctor --fix again.')
    return
  }
  const alongside = read.log.length > 0 ? emailSyncPlans(read) : []
  const change = { description: `Turn the email webhook ${url} back on: its route answers the probe now.${alongside.length > 0 ? ` The deployment runs an older backend, whose sync makes the rest with it: ${alongside.join(', ')}.` : ''}` }
  if (!await confirm(change)) {
    report.skipped.push('email-webhook-enabled')
    return
  }
  const switched = await emailSync(rootDir, { prod, enableWebhook: true })
  if (switched?.webhook.changed !== 'enabled') throw new Error(`the webhook ${url} was not turned back on: it is gone, or was changed since it was read.`)
  report.applied.push('email-webhook-enabled')
  report.reenabled.push('email')
  print(`[nuxt-backend] doctor --fix: email provider: ${change.description}`)
  print(`[nuxt-backend] ${REPLAY_HINT}`)
}

/**
 * Apply, after confirmation, what the provider findings recommend. A
 * provider that cannot be read is left alone; a write the provider refuses
 * is printed, counted as failed, and the rest goes on. Ctrl-C at a question
 * ends the run.
 */
export async function fixProviderSettings(rootDir: string, { prod, confirm, print, billing = true, email = true }: { prod: boolean, confirm: ConfirmChange, print: (line: string) => void, billing?: boolean, email?: boolean }, deps: ProviderFixDeps = {}): Promise<ProviderFixReport> {
  const report: ProviderFixReport = { applied: [], skipped: [], reenabled: [], failed: [] }
  const probe = deps.probe ?? probeWebhookRoute
  const emailSync = deps.emailSync ?? runEmailSync
  const steps: Array<['billing' | 'email', () => Promise<void>]> = []
  if (billing) steps.push(['billing', () => fixBilling(rootDir, { prod, confirm, print, report, probe })])
  if (email) steps.push(['email', () => fixEmail(rootDir, { prod, confirm, print, report, probe, emailSync })])
  for (const [provider, step] of steps) {
    try {
      await step()
    }
    catch (error) {
      if (error instanceof Interrupted) throw error
      report.failed.push(provider)
      print(`[nuxt-backend] doctor --fix: the ${provider} provider refused a change: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (report.skipped.length > 0) print(`[nuxt-backend] doctor --fix: left as they are (not confirmed): ${report.skipped.join(', ')}.`)
  return report
}

/** What `doctor --fix`'s `email sync` step came to. */
export type EmailSyncFixOutcome = 'applied' | 'unchanged' | 'declined' | 'skipped' | 'failed'

/**
 * What a dry-run sync would change: an entry to create or update, a
 * provider id to store on the deployment for one it found, the webhook, its
 * signing secret stored where the deployment has none, or a flow the
 * deployment does not run as declared, a removed one it still runs among
 * them. A backend older than `ids` and `flows.retired` reports neither.
 */
function emailSyncPlans(report: EmailSyncReport): string[] {
  const entries = report.log.filter(entry => entry.action === 'would-create' || entry.action === 'would-update').map(entry => `${entry.action === 'would-create' ? 'create' : 'update'} the ${entry.kind} ${entry.key}`)
  const ids = (report.ids ?? []).map(id => `store the provider's id for the ${id.kind} ${id.key} on the deployment`)
  const webhook = report.webhook.action === 'would-create' ? [`create the webhook ${report.webhook.url} and store its signing secret on the deployment as EMAIL_WEBHOOK_SECRET`] : report.webhook.action === 'would-update' ? [`give the webhook ${report.webhook.missingEvents.join(', ')}`] : []
  const secret = report.webhook.changed === 'would-read-secret' ? ['store the webhook\'s signing secret on the deployment as EMAIL_WEBHOOK_SECRET'] : []
  const flows = (report.flows?.unsynced ?? []).map(flow => `configure the flow ${flow}`)
  const retired = (report.flows?.retired ?? []).map(flow => `stop the flow ${flow}, which \`email.lifecycle\` no longer declares`)
  return [...entries, ...ids, ...webhook, ...secret, ...flows, ...retired]
}

/**
 * What the support inbox's dry run would change: the inbox made, the
 * webhook given the inbound events, or, when the email sync makes the
 * webhook, the new one given them right after.
 */
function inboundSyncPlans(inbound: InboundSyncReport, email: EmailSyncReport): string[] {
  const inbox = inbound.inbox === 'would-create' ? [`create the support inbox ${inbound.support}`] : []
  if (inbound.webhook.state === 'would-update') return [...inbox, `give the webhook ${inbound.webhook.added.join(', ')}`]
  const madeFirst = inbound.support !== null && inbound.webhook.state === 'missing' && email.webhook.action === 'would-create'
  return [...inbox, ...madeFirst ? ['give the new webhook the support inbox\'s events'] : []]
}

/**
 * The support inbox's half of the plan, from `backend:syncInbound`'s own dry
 * run: nothing when the deployment has no inbound sync. A deployment that
 * cannot plan it (a backend pushed before it had a dry run) has the whole
 * inbound sync to confirm, as `email sync` runs it.
 */
async function planInboundSync(rootDir: string, prod: boolean, email: EmailSyncReport, plan: typeof runInboundSync): Promise<{ plans: string[], lines: string[] }> {
  let inbound: InboundSyncReport | null
  try {
    inbound = await plan(rootDir, { prod, dryRun: true })
  }
  catch (error) {
    return { plans: [`sync the support inbox, which the deployment could not plan (${error instanceof Error ? error.message : String(error)})`], lines: [] }
  }
  if (!inbound) return { plans: [], lines: [] }
  return { plans: inboundSyncPlans(inbound, email), lines: inboundSyncLines(inbound) }
}

/** How {@link syncEmailOnFix} reads the deployment and writes it: `email sync`'s dry runs, then `email sync` itself. */
export interface EmailSyncFixDeps {
  plan?: typeof runEmailSync
  planInbound?: typeof runInboundSync
  apply?: typeof runEmailSyncCommand
}

/**
 * `doctor --fix`'s `email sync`, confirmed like the provider settings: a
 * dry run of the sync and of the support inbox's first, their lines
 * printed, then the sync itself only once `confirm` agrees (`--yes`, or a
 * yes at a terminal; nobody at one declines), on dev and `--prod` alike,
 * since it writes the email provider's account. The question names every
 * change, the webhook's secret stored on the deployment and the support
 * inbox's among them, and is not asked when neither dry run finds one. A
 * deployment that cannot sync (no `EMAIL_API_KEY`, a send-only key, no
 * `backend:syncEmail`) is skipped, as doctor's findings name it; a refusal,
 * a provider error or a sync that leaves something undone fails.
 */
export async function syncEmailOnFix(rootDir: string, { prod, confirm, print }: { prod: boolean, confirm: ConfirmChange, print: (line: string) => void }, deps: EmailSyncFixDeps = {}): Promise<EmailSyncFixOutcome> {
  const planned = await planEmailSync(rootDir, prod, print, deps.plan ?? runEmailSync)
  if (typeof planned === 'string') return planned
  const inbound = await planInboundSync(rootDir, prod, planned.report, deps.planInbound ?? runInboundSync)
  const plans = [...planned.plans, ...inbound.plans]
  if (plans.length === 0) {
    print('[nuxt-backend] doctor --fix: email sync: the email provider has what the `email` key of defineBackend declares.')
    return 'unchanged'
  }
  for (const line of [...emailSyncLines(planned.report), ...inbound.lines]) print(line)
  const account = prod ? 'production\'s email provider account' : 'the dev email provider account'
  if (!await confirm({ description: `Sync ${account}: ${plans.join(', ')}.` })) return 'declined'
  const synced = await (deps.apply ?? runEmailSyncCommand)(rootDir, { prod }, print).catch((error: unknown) => {
    print(`[nuxt-backend] ${error instanceof Error ? error.message : String(error)}`)
  })
  if (synced?.errors.length === 0) return 'applied'
  print(`[nuxt-backend] doctor --fix: email sync failed: run \`npx nuxt-backend email sync${prod ? ' --prod --yes' : ''}\` for its full output.`)
  return 'failed'
}

/** The dry run {@link syncEmailOnFix} asks about: its report and what it would change, or why there is nothing to ask. */
async function planEmailSync(rootDir: string, prod: boolean, print: (line: string) => void, plan: typeof runEmailSync): Promise<EmailSyncFixOutcome | { report: EmailSyncReport, plans: string[] }> {
  let report: EmailSyncReport | null
  try {
    report = await plan(rootDir, { prod, dryRun: true })
  }
  catch (error) {
    print(`[nuxt-backend] doctor --fix: email sync failed: ${error instanceof Error ? error.message : String(error)}`)
    return 'failed'
  }
  if (!report) {
    print(`[nuxt-backend] doctor --fix: email sync skipped: the deployment has no backend:syncEmail.`)
    return 'skipped'
  }
  if (report.key !== 'full') {
    for (const line of emailSyncLines(report)) print(line)
    return 'skipped'
  }
  return { report, plans: emailSyncPlans(report) }
}

/**
 * The confirmation `doctor --fix` asks with: every change with `yes`; at a
 * terminal, a question per change; otherwise none, and the change is
 * listed instead (a script passes `--yes`).
 */
export function changeConfirmation({ yes, interactive, ask, print }: { yes: boolean, interactive: boolean, ask: (question: string) => Promise<string>, print: (line: string) => void }): ConfirmChange {
  return async ({ description }) => {
    if (yes) return true
    if (!interactive) {
      print(`[nuxt-backend] doctor --fix: would ${description.charAt(0).toLowerCase()}${description.slice(1)} Run at a terminal to confirm it, or pass --yes.`)
      return false
    }
    return /^y(?:es)?$/i.test((await ask(`${description} Apply? [y/N] `)).trim())
  }
}
