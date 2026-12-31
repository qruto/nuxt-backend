/**
 * `nuxt-backend email sync`: what `billing sync` does for the catalog, for
 * email. The deployment does the provider's side with its own
 * `EMAIL_API_KEY` (the internal action
 * `backend:syncEmail`), so the key never leaves it:
 *
 * - the topics `defineBackend({ email: { topics } })` declares, the segment that holds the
 *   app's accounts and the contact properties `contactProperties` declares
 *   are created at the provider, or found and brought up to date; their ids
 *   stay on the deployment, none in the app's code;
 * - the webhook (`<site>/email/events`) is pointed at every event the
 *   package reads. The signing secret of one it creates, or of one it finds
 *   while the deployment has none, is stored on the deployment as
 *   `EMAIL_WEBHOOK_SECRET`, here, never printed;
 * - each sender's domain is added at the provider when the account lacks it,
 *   and read for its region and its DMARC policy; while it is not verified,
 *   the link that adds its DNS records at its DNS host is printed, or the
 *   records themselves for a host that takes no link;
 * - the support inbox (`backend:syncInbound`) is found or created, its domain
 *   read, and the webhook given the inbound events, with what is left to do
 *   by hand.
 *
 * It changes nothing that is right already, so run it after each change.
 * `doctor` reads its dry run for findings; `doctor --fix` runs it.
 */
import { defineCommand } from 'citty'
import { runConvex } from '../convex-cli'
import type { EmailSyncReport } from '../convex/email/sync'
import type { InboundSyncReport } from '../convex/email/inbound/index'
import { deploymentFlags, executeEnvPush } from '../env-push'
import { finding, type PreflightFinding } from '../diagnostics/findings'
import { type Outcome, withContract } from './contract'
import { DEPLOY_COMMAND } from './deploy/host'
import { CommandFailure, type Failure, failureOf } from './failure'
import { BACKEND_MODULE, keepTheStar } from '../backend-file'

export type { EmailSyncReport } from '../convex/email/sync'

/** What `email sync` did: the deployment's report, without the webhook's secret. */
export interface EmailSyncData {
  log: EmailSyncReport['log']
  webhook: { url: string | null, action: EmailSyncReport['webhook']['action'], secret: 'stored' | 'not-stored' | 'none' }
  senders: EmailSyncReport['senders']
  region: EmailSyncReport['region']
  /** The support inbox's sync: `null` when it did not run (a dry run, a key that cannot manage the account, or no `backend:syncInbound` on the deployment). */
  inbound: InboundSyncReport | null
}

export interface EmailSyncCommandOptions {
  prod?: boolean
  dryRun?: boolean
  /** The webhook's URL; `off` leaves it alone; unset is `<site>/email/events`. */
  webhook?: string
  /** Turn the webhook back on when the provider turned it off, and nothing else. */
  enableWebhook?: boolean
  /** Rotate the webhook's signing secret, and nothing else. */
  rotateWebhookSecret?: boolean
}

/** `convex run` found no such function on the deployment: a setup this app does not have. */
function namesNoFunction(error: unknown): boolean {
  // A ConvexCliError knows it from the whole stderr; anything else is read off its message.
  if (typeof (error as { missingFunction?: unknown } | null)?.missingFunction === 'boolean') return (error as { missingFunction: boolean }).missingFunction
  return /could not find|not found|no such function/i.test(error instanceof Error ? error.message : String(error))
}

/**
 * How long `email sync` waits for the deployment: the sync paces its calls
 * to the provider's rate limit and waits out a refused one, so on a key
 * allowed two calls a second it takes a minute or more.
 */
const EMAIL_SYNC_TIMEOUT_MS = 5 * 60_000

/** What a deployment without the email sync is missing. */
export function noEmailSync(rootDir: string): string {
  return `The deployment has no ${BACKEND_MODULE}:syncEmail: ${keepTheStar(rootDir)}.`
}

/** Run the deployment's email sync: `null` when it has no `backend:syncEmail` (nothing pushed yet, or a `backend.ts` that does not export it). */
export async function runEmailSync(rootDir: string, { prod = false, dryRun = false, webhook, enableWebhook, rotateWebhookSecret }: EmailSyncCommandOptions = {}, run: typeof runConvex = runConvex): Promise<EmailSyncReport | null> {
  let stdout: string
  try {
    ({ stdout } = await run(rootDir, ['run', ...deploymentFlags({ prod }), 'backend:syncEmail', JSON.stringify({ dryRun, ...(webhook ? { webhook } : {}), ...(enableWebhook ? { enableWebhook } : {}), ...(rotateWebhookSecret ? { rotateWebhookSecret } : {}) })], { timeout: EMAIL_SYNC_TIMEOUT_MS }))
  }
  catch (error) {
    if (namesNoFunction(error)) return null
    throw error
  }
  return JSON.parse(stdout) as EmailSyncReport
}

/**
 * Run the deployment's inbound sync (the support inbox, its domain, the
 * webhook's inbound events): `null` when it has no `backend:syncInbound`. A
 * dry run (`doctor --fix`'s plan) changes nothing. The sync itself passes
 * what `--webhook` says (a URL, or `off`) only when it was given, so a backend that
 * takes no argument still runs it.
 */
export async function runInboundSync(rootDir: string, { prod = false, dryRun = false, webhook }: { prod?: boolean, dryRun?: boolean, webhook?: string } = {}, run: typeof runConvex = runConvex): Promise<InboundSyncReport | null> {
  let stdout: string
  try {
    ({ stdout } = await run(rootDir, ['run', ...deploymentFlags({ prod }), 'backend:syncInbound', JSON.stringify({ ...(dryRun ? { dryRun } : {}), ...(webhook ? { webhook } : {}) })]))
  }
  catch (error) {
    if (namesNoFunction(error)) return null
    throw error
  }
  return JSON.parse(stdout) as InboundSyncReport
}

/** What became of the webhook's inbound events: left alone when it was not looked for, which `--webhook off` asks. */
function inboundWebhookLine({ state, id, added }: InboundSyncReport['webhook']): string {
  if (state === 'ok' && !id) return '  skipped       webhook   inbound events (--webhook off)'
  const events = added.length ? ` — ${state === 'would-update' ? 'would add' : 'added'} ${added.join(', ')}` : ''
  return `  ${(state === 'ok' ? 'exists' : state).padEnd(13)} webhook   inbound events${events}`
}

/** The inbound sync's report as lines a person reads. */
export function inboundSyncLines(report: InboundSyncReport): string[] {
  if (!report.support) return ['  ·             inbox     none: defineBackend({ email: { inbound: { support } } }) names no support address']
  const lines = [`  ${(report.inbox ?? 'missing').padEnd(13)} inbox     ${report.support}`]
  if (report.domain) lines.push(`  ·             domain    ${report.domain.name}: ${report.domain.status}, receiving ${report.domain.receiving ? 'on' : 'off'}`)
  lines.push(inboundWebhookLine(report.webhook))
  for (const todo of report.todo) lines.push(`  todo          inbound   ${todo}`)
  return lines
}

/**
 * The support inbox's part of `email sync`, after the rest: skipped on a
 * dry run (`doctor --fix` plans it with the inbound sync's own) and without
 * a full-access key, said in one line when the deployment has no
 * `backend:syncInbound`. Answers its report, and whether it failed.
 */
async function syncInbound(rootDir: string, report: EmailSyncReport, { prod, webhook }: { prod: boolean, webhook: string | undefined }, print: (line: string) => void): Promise<{ inbound: InboundSyncReport | null, failed: boolean }> {
  if (report.key !== 'full') return { inbound: null, failed: false }
  if (report.dryRun) {
    print('  skipped       inbound   a dry run leaves the support inbox and its webhook events unchecked')
    return { inbound: null, failed: false }
  }
  try {
    const inbound = await runInboundSync(rootDir, { prod, ...(webhook ? { webhook } : {}) })
    if (!inbound) print(`  skipped       inbound   the deployment has no backend:syncInbound: push the backend to sync the support inbox`)
    else for (const line of inboundSyncLines(inbound)) print(line)
    return { inbound, failed: false }
  }
  catch (error) {
    print(`[nuxt-backend] email sync: the support inbox's sync failed: ${error instanceof Error ? error.message : String(error)}`)
    return { inbound: null, failed: true }
  }
}

/** The report as lines a person reads. */
export function emailSyncLines(report: EmailSyncReport): string[] {
  if (report.key === 'missing') return ['EMAIL_API_KEY is not set on the deployment: nothing to sync. Add it to .env.local and run `npx nuxt-backend env push`.']
  if (report.key === 'restricted') return ['EMAIL_API_KEY may only send: topics, segments and webhooks need a full-access key. Create one at the email provider and run `npx nuxt-backend env push --force`.']
  const lines = report.log.map(entry => `  ${entry.action.padEnd(13)} ${entry.kind.padEnd(9)} ${entry.key}${entry.note ? ` — ${entry.note}` : ''}`)
  if (report.topics === 0) lines.push('  ·             topic     none declared on defineBackend({ email: { topics } })')
  lines.push(...webhookLines(report.webhook))
  for (const sender of report.senders) {
    lines.push(`  ·             sender    ${sender.variable} ${sender.domain}: ${sender.status ? `${sender.status.replace(/_/g, ' ')}, ` : ''}region ${sender.region ?? 'unknown'}, DMARC ${sender.dmarc ? `p=${sender.dmarc}` : 'missing'}`)
  }
  lines.push(...domainLines(report.senders))
  if (report.region.expected && report.region.actual && report.region.expected !== report.region.actual) {
    lines.push(`  drift         region    EMAIL_REGION is ${report.region.expected}, and the sending domain sends from ${report.region.actual}: set EMAIL_REGION=${report.region.actual}.`)
  }
  return lines
}

/** What is left to do at the DNS host of each domain that is not verified: a link to open, or the records to add. */
function domainLines(senders: EmailSyncReport['senders']): string[] {
  const waiting = new Map(senders.flatMap(({ domain, dns }) => dns ? [[domain, dns] as const] : []))
  return [...waiting].flatMap(([domain, dns]) => 'links' in dns
    ? dns.links.map(link => `  todo          domain    ${domain}: open this link and approve its DNS records at ${dns.host}: ${link}`)
    : dns.records.length > 0
      ? [
          `  todo          domain    ${domain}: add these DNS records where you manage it:`,
          ...dns.records.map(record => `                          ${record.type.padEnd(5)} ${record.name}  ${record.value}${record.priority === undefined ? '' : `  (priority ${record.priority})`}`),
        ]
      : [])
}

/** The webhook's lines: where it points, what it lacks, and whether it was turned back on. */
function webhookLines(hook: EmailSyncReport['webhook']): string[] {
  if (!hook.url) return ['  skipped       webhook   (--webhook off, or no site to point it at)']
  const lacks = hook.missingEvents.length ? ` — lacks ${hook.missingEvents.join(', ')}` : ''
  const off = hook.enabled === false ? ' — turned off at the provider' : ''
  const lines = [`  ${hook.action.padEnd(13)} webhook   ${hook.url}${lacks}${off}`]
  if (hook.changed === 'enabled' || hook.changed === 'would-enable') lines.push(`  ${hook.changed.padEnd(13)} webhook   delivering again`)
  if (hook.changed === 'would-read-secret') lines.push('  would-store   webhook   its signing secret, which the deployment lacks')
  return lines
}

/** What `doctor` reports of the email webhook: still delivering, and sending every event the package reads. */
function webhookFindings(hook: EmailSyncReport['webhook']): PreflightFinding[] {
  if (!hook.url) return []
  return [
    ...hook.enabled === undefined ? [] : [emailWebhookEnabledFinding(hook.enabled)],
    hook.action === 'exists'
      ? finding('email-webhook-events', 'pass', 'The email webhook sends every event the package reads.')
      : finding('email-webhook-events', 'warn', hook.action === 'would-create' ? `No webhook at the email provider points at ${hook.url}.` : `The email webhook does not send ${hook.missingEvents.join(', ')}.`, 'Run `npx nuxt-backend email sync` (or `doctor --fix`).'),
  ]
}

/** What `doctor` reports of the email setup, from a dry-run sync. */
export function emailSyncFindings(report: EmailSyncReport, { prod }: { prod: boolean }): PreflightFinding[] {
  const flows = flowFindings(report)
  if (report.key === 'missing') return flows
  if (report.key === 'restricted') {
    return [finding('email-key-permission', 'warn', 'EMAIL_API_KEY may only send: topics, contacts and broadcasts need a full-access key.', 'Create a full-access key at the email provider, put it in .env.local and run `npx nuxt-backend env push --force`.'), ...flows]
  }
  const findings = [finding('email-key-permission', 'pass', 'EMAIL_API_KEY has full access.'), ...flows]
  const lacking = report.log.filter(entry => entry.kind === 'topic' && entry.action !== 'exists')
  if (report.topics > 0) {
    findings.push(lacking.length === 0
      ? finding('email-topics', 'pass', `Every declared topic exists at the email provider (${report.topics}).`)
      : finding('email-topics', 'warn', `The email provider lacks or differs on ${lacking.map(entry => entry.key).join(', ')}.`, 'Run `npx nuxt-backend email sync` (or `doctor --fix`).'))
  }
  findings.push(...webhookFindings(report.webhook))
  findings.push(...regionFindings(report))
  if (prod && report.topics > 0 && !report.postalAddress) {
    findings.push(finding('email-postal-address', 'fail', 'Topics are declared and the brand has no postal address: marketing email must carry one.', 'Set `backend.brand.address` in app.config.'))
  }
  if (prod && report.topics > 0 && !report.senders.some(sender => sender.variable === 'EMAIL_MARKETING_FROM')) {
    findings.push(finding('email-marketing-from', 'warn', 'Topics are declared and EMAIL_MARKETING_FROM is not set: marketing mail goes from EMAIL_FROM, so a complaint about it can hold up sign-in codes.', 'Set EMAIL_MARKETING_FROM to an address on a subdomain of its own, then run `npx nuxt-backend env push --prod --yes`.'))
  }
  return findings
}

/** Whether the provider still delivers to the webhook: it turns off one whose deliveries keep failing. */
function emailWebhookEnabledFinding(enabled: boolean): PreflightFinding {
  return enabled
    ? finding('email-webhook-enabled', 'pass', 'The email provider delivers to the webhook.')
    : finding(
        'email-webhook-enabled',
        'warn',
        'The email provider turned the webhook off after its deliveries kept failing: bounces, complaints and topic changes reach the deployment no more.',
        'Run `npx nuxt-backend doctor --fix`: once the route answers its probe, it turns the webhook back on (after you confirm), and you can replay what was held back.',
      )
}

/**
 * `EMAIL_REGION` against the region the provider sends the sending
 * domain's mail from, which it sets per domain: a mismatch warns, naming
 * the value to set. Nothing when either is unknown.
 */
function regionFindings(report: EmailSyncReport): PreflightFinding[] {
  const { expected, actual } = report.region
  if (!actual) return []
  if (!expected) return [finding('email-region', 'pass', `The sending domain sends from ${actual}; EMAIL_REGION is not set, so nothing records it.`)]
  return [expected === actual
    ? finding('email-region', 'pass', `EMAIL_REGION is ${actual}, the sending domain's region.`)
    : finding('email-region', 'warn', `EMAIL_REGION is ${expected}, but the email provider sends the sending domain's mail from ${actual}: the privacy pages and the data map name the wrong region.`, `Set EMAIL_REGION=${actual} in .env.local and run \`npx nuxt-backend env push\` (\`--prod --yes\` for production).`)]
}

/**
 * The lifecycle flows: each declared one runs on the deployment as the code
 * declares it, with its template and automation at the provider. A flow
 * `email sync` has not caught up with starts nothing: its events are
 * tracked, and no email follows.
 */
function flowFindings(report: EmailSyncReport): PreflightFinding[] {
  const declared = report.flows?.declared ?? []
  if (declared.length === 0) return []
  const missing = new Set([...(report.flows?.unsynced ?? []), ...report.log.filter(entry => (entry.kind === 'template' || entry.kind === 'automation') && entry.action !== 'exists').map(entry => entry.key)])
  return [missing.size === 0
    ? finding('email-flows', 'pass', `Every lifecycle flow runs, with its template and automation at the email provider (${declared.length}).`)
    : finding('email-flows', 'warn', `${[...missing].join(', ')} ${missing.size === 1 ? 'is' : 'are'} not synced: ${missing.size === 1 ? 'it starts' : 'they start'} nothing until \`email sync\` runs.`, 'Run `npx nuxt-backend email sync` (or `doctor --fix`).')]
}

/** Store the webhook's signing secret on the deployment, never printed, and say so. */
async function storeSecret(rootDir: string, secret: string, prod: boolean, print: (line: string) => void): Promise<'stored' | 'not-stored'> {
  const [outcome] = await executeEnvPush(rootDir, [{ name: 'EMAIL_WEBHOOK_SECRET', action: 'update', detail: 'the webhook email sync created or found', value: secret }], { prod })
  if (outcome?.outcome === 'set') {
    print('[nuxt-backend] Stored the webhook\'s signing secret on the deployment as EMAIL_WEBHOOK_SECRET.')
    return 'stored'
  }
  print(`[nuxt-backend] The webhook's signing secret could not be stored (${outcome?.error ?? 'unknown error'}). Copy it from the email provider and run \`npx convex env set ${prod ? '--prod ' : ''}EMAIL_WEBHOOK_SECRET\`.`)
  return 'not-stored'
}

/** What an `email sync` left undone: a key that cannot manage the account, a secret not stored, the support inbox not synced. */
function syncErrors(report: EmailSyncReport, { secret, inboundFailed, prod }: { secret: EmailSyncData['webhook']['secret'], inboundFailed: boolean, prod: boolean }): Failure[] {
  const open = `npx nuxt-backend open email${prod ? ' --prod' : ''}`
  if (report.key === 'missing') return [{ code: 'email-transport', message: 'EMAIL_API_KEY is not set on the deployment, so there is nothing to sync.', fix: open, kind: 'person' }]
  if (report.key === 'restricted') return [{ code: 'email-key-permission', message: 'EMAIL_API_KEY may only send: topics, segments and webhooks need a full-access key.', fix: open, kind: 'person' }]
  return [
    ...secret === 'not-stored' ? [{ code: 'email-webhook-secret', message: 'the webhook\'s signing secret could not be stored on the deployment.', fix: `npx convex env set${prod ? ' --prod' : ''} EMAIL_WEBHOOK_SECRET` }] : [],
    ...inboundFailed ? [{ code: 'inbound-failed', message: 'the support inbox was not synced; the progress lines say why.' }] : [],
  ]
}

/** Run `email sync` end to end: the deployment's sync, then the webhook's secret stored where the deployment lacks it. */
export async function runEmailSyncCommand(rootDir: string, options: EmailSyncCommandOptions, print: (line: string) => void): Promise<{ data: EmailSyncData, errors: Failure[] }> {
  const prod = options.prod === true
  const report = await runEmailSync(rootDir, options).catch((error: unknown) => {
    throw new CommandFailure(failureOf(error))
  })
  if (!report) throw new CommandFailure({ code: 'backend-outdated', message: noEmailSync(rootDir), fix: prod ? DEPLOY_COMMAND : 'npx nuxt-backend dev' })
  for (const line of emailSyncLines(report)) print(line)
  const secret = report.webhook.secret ? await storeSecret(rootDir, report.webhook.secret, prod, print) : 'none'
  // After the webhook exists, so the inbound sync finds it and adds its events.
  const { inbound, failed } = await syncInbound(rootDir, report, { prod, webhook: options.webhook }, print)
  const { webhook, log, senders, region } = report
  return {
    data: { log, webhook: { url: webhook.url, action: webhook.action, secret }, senders, region, inbound },
    errors: syncErrors(report, { secret, inboundFailed: failed, prod }),
  }
}

export const emailSync = withContract('email sync', {
  sideEffects: ['writes provider accounts', 'writes the dev deployment'],
  byFlag: { '--prod --yes': ['writes provider accounts', 'writes production'] },
  data: '`{ log: [{ action, kind, key, id?, note? }], webhook: { url, action, secret }, senders: [{ variable, domain, status?, region, dmarc, dns? }], region, inbound }`: `webhook.secret` is `stored`, `not-stored` or `none`, never the value; a sender\'s `dns` is what verifies its domain until it is verified, `{ host, links }` to open or `{ records }` to add by hand; and `inbound` is the support inbox, or `null`',
  exitCodes: {
    3: '`EMAIL_API_KEY` is not set on the deployment, or may only send',
  },
}, {
  meta: { name: 'sync', description: 'Create the email topics, the accounts\' segment and the contact properties the `email` key of defineBackend declares at the email provider, point the deployment\'s webhook at every event the package reads (storing its signing secret where the deployment has none), add each sender\'s domain and print the link that adds its DNS records, and sync the support inbox' },
  args: {
    prod: { type: 'boolean', description: 'Sync production\'s email account and write the production deployment', default: false },
    webhook: { type: 'string', description: 'Point the webhook at this URL (default: <site>/email/events of the deployment written; "off" to leave it alone)' },
  },
  run: ({ args, rootDir, dryRun, print }): Promise<Outcome<EmailSyncData>> => runEmailSyncCommand(rootDir, { prod: args.prod, dryRun, ...(args.webhook ? { webhook: args.webhook } : {}) }, print),
})

export const email = defineCommand({
  meta: { name: 'email', description: 'Email helpers' },
  subCommands: { sync: emailSync, inbox: () => import('./inbox').then(module => module.inbox) },
})
