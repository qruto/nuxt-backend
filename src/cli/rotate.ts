/**
 * `nuxt-backend env rotate <name>`: change a secret the package reads
 * without signing anyone out or refusing a webhook delivery. The new value
 * goes in beside the old, both are accepted for a while, then the old one
 * retires. Values are read through `convex env get` and written on
 * `convex env set`'s stdin; none is ever printed.
 *
 * - `AUTH_SECRET` is versioned (src/convex/core/secrets.ts): the new value
 *   signs from now on, the old one verifies for 30 days, and the session
 *   signing keys rotate with it (`keys:rotate`). Convex reads the key set
 *   afresh at each write of the secret, whose versions its URL names
 *   (src/convex/auth.config.ts), so it knows a new key before it meets it.
 *   A later run retires the old one once the window passed. `--retire`, for
 *   a leak, makes a new value and retires every other at once, the current
 *   one of a rotation under way too. Authenticator apps move to the new one first
 *   (./reseal.ts).
 * - `EMAIL_WEBHOOK_SECRET` rotates at the email provider, which signs with
 *   the new and the old secret for 24 hours; the deployment takes the new.
 * - `BILLING_WEBHOOK_SECRET` is reset at the billing provider, through the
 *   adapter's `rotateSecret`, and the provider signs with the new one at
 *   once: the deployment holds `new,old` for the deliveries already on
 *   their way, then the new one alone. Where the provider makes a new
 *   secret in its dashboard only (Stripe, Dodo, Creem), the command says
 *   how and exits 3: it needs a person.
 */
import { ConvexCliError, runConvex } from '../convex-cli'
import { AUTH_SECRET_WINDOW_MS, formatAuthSecret, parseAuthSecret, retirementDue, type AuthSecretEntry, type AuthSecrets } from '../convex/core/secrets'
import { parseSecretList } from '../convex/core/webhook-guard'
import { deploymentEnvNames, deploymentFlags, generateAuthSecret, setDeploymentEnv } from '../env-push'
import { readEnvFiles } from '../deployment'
import { createBillingProvider } from '../convex/billing/providers/index'
import type { BillingProvider } from '../convex/billing/providers/provider'
import type { BillingProviderName } from '../convex/billing/providers/types'
import { readSyncDeployment, planWebhook } from './billing/deployment'
import { billingProviderTarget, keyOwner, readDeployedProvider } from './billing/target'
import { type Outcome, withContract } from './contract'
import { noEmailSync, runEmailSync } from './email'
import { type Failure, refusal } from './failure'
import { type AuthenticatorStore, authenticatorStore, resealAuthenticators } from './reseal'

/** The secrets `env rotate` rotates. */
const ROTATED_SECRETS = ['AUTH_SECRET', 'EMAIL_WEBHOOK_SECRET', 'BILLING_WEBHOOK_SECRET'] as const
export type RotatedSecret = (typeof ROTATED_SECRETS)[number]

/** The secrets with steps of their own, and where those steps are. */
const GUIDED_ELSEWHERE: Readonly<Record<string, string>> = {
  PROTECTION_PROOF_SECRET: '`new,old` on the deployment, then the new value in the app\'s env and a redeploy of the app, then the new value alone on the deployment: https://nuxt-backend.dev/docs/ship/security/secrets#what-rotates-and-how',
  PUSH_PUBLIC_KEY: 'only after a leak: a new key pair ends every push subscription. https://nuxt-backend.dev/docs/ship/security/secrets#what-rotates-and-how',
  PUSH_PRIVATE_KEY: 'only after a leak: a new key pair ends every push subscription. https://nuxt-backend.dev/docs/ship/security/secrets#what-rotates-and-how',
  BILLING_ACCESS_TOKEN: 'a provider token: make a new one in the provider\'s dashboard, `env push --force BILLING_ACCESS_TOKEN`, then revoke the old one.',
  EMAIL_API_KEY: 'a provider token: make a new one in the provider\'s dashboard, `env push --force EMAIL_API_KEY`, then revoke the old one.',
  AI_GATEWAY_API_KEY: 'a provider token: make a new one in the provider\'s dashboard, `env push --force AI_GATEWAY_API_KEY`, then revoke the old one.',
  STORAGE_SECRET_ACCESS_KEY: 'a bucket\'s access key: make a new one, set its id and its secret with `env push --force STORAGE_ACCESS_KEY_ID,STORAGE_SECRET_ACCESS_KEY`, then delete the old one. URLs it signed stop working then, and pages read new ones.',
}

/** One step, as `--json` reports it: `manual` is one the command cannot take, which a person takes in the provider's dashboard. */
export interface RotateStep {
  step: string
  outcome: 'done' | 'planned' | 'skipped' | 'manual'
  note?: string
}

/** What `env rotate` did: the steps and the secret's state after them; never a value. */
export interface RotateReport {
  name: RotatedSecret
  /** The steps, in order. */
  steps: RotateStep[]
  /** `rotating`: the new value signs and the old one still verifies; `rotated`: the new one alone. */
  state: 'rotating' | 'rotated' | 'unchanged'
  /** When the old `AUTH_SECRET` retires, under `rotating`: an ISO date. */
  retiresAt?: string
}

/** The seams the tests replace: the deployment's env, its component functions and the providers. */
export interface RotateDeps {
  getEnv?: (rootDir: string, name: string, prod: boolean) => Promise<string | null>
  setEnv?: (rootDir: string, name: string, value: string, prod: boolean) => Promise<void>
  /** Expire or remove the session signing keys of the secrets before `keyVersion`. */
  runKeys?: (rootDir: string, fn: 'rotate' | 'retire', keyVersion: number, prod: boolean) => Promise<{ expired?: number, removed?: number }>
  /** The open invite codes and links still hashed under an `AUTH_SECRET` older than `keyVersion` (`access:staleInvites`). */
  staleInvites?: (rootDir: string, keyVersion: number, now: number, prod: boolean) => Promise<{ count: number, more: boolean }>
  /** Where people's authenticator keys and backup codes are kept, encrypted (`keys:sealed`, `keys:reseal`). */
  authenticators?: (rootDir: string, prod: boolean) => AuthenticatorStore
  emailSync?: typeof runEmailSync
  /** The provider the deployment sells through: `BILLING_PROVIDER` in the local env for dev and the process env under `--prod`, else the deployment's own. */
  billingProvider?: (rootDir: string, prod: boolean) => Promise<BillingProviderName>
  resetBillingSecret?: (rootDir: string, prod: boolean) => Promise<{ secret: string } | { refusal: string }>
  newSecret?: () => string
  now?: () => number
}

export interface RotateOptions {
  prod?: boolean
  dryRun?: boolean
  retire?: boolean
}

async function deploymentValue(rootDir: string, name: string, prod: boolean): Promise<string | null> {
  const { stdout } = await runConvex(rootDir, ['env', 'get', ...deploymentFlags({ prod }), name])
  return stdout.trim() || null
}

async function runKeys(rootDir: string, fn: 'rotate' | 'retire', keyVersion: number, prod: boolean): Promise<{ expired?: number, removed?: number }> {
  const run = async (args: Record<string, unknown>) => {
    const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', `keys:${fn}`, JSON.stringify(args)])
    return JSON.parse(stdout) as { expired?: number, removed?: number }
  }
  try {
    return await run({ keyVersion })
  }
  catch (error) {
    // A deployment not pushed since 0.7.1 takes no version, and rotates every key: a leaked secret must not wait for a deploy.
    if (error instanceof Error && error.message.includes('extra field `keyVersion`')) return run({})
    throw error
  }
}

async function staleInvites(rootDir: string, keyVersion: number, now: number, prod: boolean): Promise<{ count: number, more: boolean }> {
  const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', 'access:staleInvites', JSON.stringify({ keyVersion, now })])
  return JSON.parse(stdout) as { count: number, more: boolean }
}

async function billingProvider(rootDir: string, prod: boolean): Promise<BillingProviderName> {
  const owner = await keyOwner({
    env: { ...readEnvFiles(rootDir), ...process.env },
    production: prod,
    deployed: async () => readDeployedProvider(rootDir, await deploymentEnvNames(rootDir, { prod }), prod),
  })
  if ('unsettled' in owner) throw refusal(owner.unsettled)
  return owner.provider
}

/** How each provider is named in a step a person takes. */
const PROVIDER_LABEL: Readonly<Record<BillingProviderName, string>> = { polar: 'Polar', stripe: 'Stripe', dodo: 'Dodo Payments', creem: 'Creem' }

/**
 * Whether the provider's adapter makes a new signing secret for an
 * endpoint (`rotateSecret`, with `webhooks` to find it). The adapter is
 * built only to read which members it has: it is never called.
 */
function rotatesWebhookSecret(name: BillingProviderName): boolean {
  const adapter = createBillingProvider(name, { apiKey: 'unused', environment: 'sandbox', fetch: () => Promise.reject(new Error('never called')) })
  return Boolean(adapter.rotateSecret && adapter.webhooks)
}

/** Reset the secret of the deployment's endpoint at the billing provider, through its adapter, with the token visible here. */
async function resetBillingSecret(rootDir: string, prod: boolean): Promise<{ secret: string } | { refusal: string }> {
  const env = { ...readEnvFiles(rootDir), ...process.env } as Record<string, string | undefined>
  const deployment = await readSyncDeployment(rootDir, prod)
  const target = await billingProviderTarget(env, prod, async () => deployment.billingProvider)
  if (!target) return { refusal: `BILLING_ACCESS_TOKEN is not visible here${prod ? ' (under --prod, only the process env speaks for production)' : ''}: the endpoint's secret is reset with it.` }
  if ('unsettled' in target) return { refusal: target.unsettled }
  const plan = planWebhook(undefined, { prod, deployment, env: prod ? process.env : env })
  if (!('url' in plan)) return { refusal: 'skip' in plan ? plan.skip : plan.refusal }
  const client: BillingProvider = createBillingProvider(target.provider, { apiKey: target.accessToken, environment: target.environment, fetch: (input, init) => globalThis.fetch(input, init) })
  const endpoint = await client.webhooks?.find(plan.url)
  if (!endpoint || !client.rotateSecret) return { refusal: `The billing provider has no webhook endpoint at ${plan.url}. Run \`npx nuxt-backend billing sync${prod ? ' --prod --yes' : ''}\` to create it.` }
  return client.rotateSecret(endpoint.id)
}

/** A Unix second: the version of a secret that begins signing now. */
function versionAt(now: number): number {
  return Math.floor(now / 1000)
}

/** The writes of an `AUTH_SECRET` rotation, each one a step: planned on a dry run, done otherwise. */
function authSteps(rootDir: string, { prod, dryRun }: Required<RotateOptions>, deps: Required<RotateDeps>, print: (line: string) => void, output: RotateReport) {
  const step = (entry: RotateStep) => {
    output.steps.push(entry)
    print(`  ${entry.outcome.padEnd(8)} ${entry.step}${entry.note ? ` — ${entry.note}` : ''}`)
  }
  const keys = async (fn: 'rotate' | 'retire', keyVersion: number, description: string) => {
    if (dryRun) return step({ step: description, outcome: 'planned' })
    const { expired = 0, removed = 0 } = await deps.runKeys(rootDir, fn, keyVersion, prod)
    step({ step: description, outcome: 'done', note: fn === 'rotate' ? `${expired} expired` : `${removed} removed` })
  }
  return {
    write: async (description: string, value: string) => {
      if (dryRun) return step({ step: description, outcome: 'planned' })
      await deps.setEnv(rootDir, 'AUTH_SECRET', value, prod)
      step({ step: description, outcome: 'done' })
    },
    /**
     * Before a retirement: warn of the open invite codes and links still under
     * the older secret, which stop working with it. Read-only, so a dry run
     * counts too; a failed count warns that it could not and goes on.
     */
    countStaleInvites: async (keyVersion: number) => {
      const description = 'count the open invite codes still hashed under the old AUTH_SECRET (access:staleInvites)'
      try {
        const { count, more } = await deps.staleInvites(rootDir, keyVersion, deps.now(), prod)
        const total = `${count}${more ? '+' : ''}`
        step({ step: description, outcome: 'done', note: `${total} open` })
        if (count > 0) print(`  Warning: open invite codes or links still hashed under the old AUTH_SECRET: ${total}. Each one stops working when it retires, and its holder needs a new one.`)
      }
      catch {
        step({ step: description, outcome: 'skipped', note: 'the count failed' })
        print('  Warning: the open invite codes under the old AUTH_SECRET could not be counted. Any not used since the rotation stop working when it retires.')
      }
    },
    /**
     * Before a retirement: authenticator apps and their backup codes move to
     * the current secret. Without it their accounts could never sign in
     * again, so a failure stops the retirement; after a leak (`leaked`) it
     * warns instead, since that secret must not wait.
     */
    moveAuthenticators: async (entries: readonly AuthSecretEntry[], leaked: boolean) => {
      const description = 'encrypt authenticator apps and backup codes with the current AUTH_SECRET (keys:reseal)'
      if (dryRun) return step({ step: description, outcome: 'planned' })
      try {
        const { moved, unreadable } = await resealAuthenticators(deps.authenticators(rootDir, prod), entries)
        step({ step: description, outcome: 'done', note: `${moved} moved${unreadable > 0 ? `, ${unreadable} no live secret opens` : ''}` })
      }
      catch (error) {
        const why = error instanceof ConvexCliError && error.missingFunction ? 'the deployment runs an older nuxt-backend: push your backend, then run this again' : error instanceof Error ? error.message : String(error)
        if (!leaked) throw refusal(`The old AUTH_SECRET was not retired, since accounts with an authenticator app would be locked out: ${why}.`)
        step({ step: description, outcome: 'skipped', note: why })
        print('  Warning: people who set up an authenticator app before this rotation can\'t sign in with it any more. A passkey still works.')
      }
    },
    rotateKeys: (keyVersion: number) => keys('rotate', keyVersion, 'expire the session signing keys (keys:rotate): the next token is signed with a new key, the old keys stay published'),
    retireKeys: (keyVersion: number) => keys('retire', keyVersion, 'remove the session signing keys the rotation expired (keys:retire)'),
  }
}

/** A rotation under way: its old secret retires once the window passed. */
async function retirePrevious(current: AuthSecrets, steps: ReturnType<typeof authSteps>, now: number): Promise<void> {
  const signing = current.entries![0]!
  if (!retirementDue(current, now)) {
    throw refusal(`A rotation is under way: the previous AUTH_SECRET verifies until ${new Date(signing.version * 1000 + AUTH_SECRET_WINDOW_MS).toISOString()}. Run \`env rotate AUTH_SECRET\` again then to retire it. After a leak, --retire replaces the current one too and ends both now.`)
  }
  await steps.countStaleInvites(signing.version)
  await steps.moveAuthenticators(current.entries!, false)
  // The keys first: none is left encrypted with the secret about to go, and
  // the set Convex reads after the write holds the current one alone.
  await steps.retireKeys(signing.version)
  await steps.write('retire the previous AUTH_SECRET: the current one alone signs and verifies', formatAuthSecret([signing]))
}

/** After a new dev secret: `.env.local` may hold the old one, which a forced push would put back. */
function warnOfLocalSecret(rootDir: string, prod: boolean, print: (line: string) => void): void {
  if (prod || !readEnvFiles(rootDir).AUTH_SECRET) return
  print('  .env.local still holds the old AUTH_SECRET: nothing pushes it over the deployment\'s, but `env push --force AUTH_SECRET` would. Remove it from .env.local, or leave --force alone.')
}

/** `AUTH_SECRET`: a new version beside the old and the keys rotated, or the old one retired. */
async function rotateAuthSecret(rootDir: string, flags: Required<RotateOptions>, deps: Required<RotateDeps>, print: (line: string) => void): Promise<RotateReport> {
  const { prod, dryRun, retire } = flags
  const output: RotateReport = { name: 'AUTH_SECRET', steps: [], state: 'unchanged' }
  const current = parseAuthSecret(await deps.getEnv(rootDir, 'AUTH_SECRET', prod))
  if (!current) throw refusal(`AUTH_SECRET is not set on the ${prod ? 'production ' : ''}deployment: set one first (\`npx nuxt-backend env push${prod ? ' --prod --yes' : ''}\`).`)
  const steps = authSteps(rootDir, flags, deps, print, output)
  const now = deps.now()
  const finished = dryRun ? 'rotating' as const : 'rotated' as const
  // After a leak whoever holds the env has every value in it, so `--retire` never keeps the current one.
  if (current.previous.length > 0 && !retire) {
    await retirePrevious(current, steps, now)
    return { ...output, state: finished }
  }
  const kept: AuthSecretEntry[] = current.entries ?? [{ version: 0, value: current.current }]
  // Always above the ones it replaces, whatever clock wrote those: the keys go by the version.
  const signing: AuthSecretEntry = { version: Math.max(versionAt(now), ...kept.map(entry => entry.version + 1)), value: deps.newSecret() }
  // A chosen secret with a comma can't stand in the list: the deployment would read the whole value as one new secret.
  const both = formatAuthSecret([signing, ...kept])
  const listed = parseAuthSecret(both)?.entries?.length === kept.length + 1
  if (!listed && !retire) {
    throw refusal('The current AUTH_SECRET holds a comma, so it can\'t verify beside a new one. Run `env rotate AUTH_SECRET --retire` to replace it at once: everyone signs in again, and links it signed stop working.')
  }
  // The new secret first, so the key made next is encrypted with it; then the keys rotate.
  await steps.write('set a new AUTH_SECRET beside the old one: the new one signs, the old one still verifies', listed ? both : formatAuthSecret([signing]))
  await steps.rotateKeys(signing.version)
  if (retire) {
    // Sessions and links the old values signed stop with them.
    await steps.countStaleInvites(signing.version)
    await steps.moveAuthenticators([signing, ...kept], true)
    await steps.retireKeys(signing.version)
    await steps.write('retire the old AUTH_SECRET at once (--retire): sessions and links it signed stop working', formatAuthSecret([signing]))
    warnOfLocalSecret(rootDir, prod, print)
    return { ...output, state: finished }
  }
  const retiresAt = new Date(signing.version * 1000 + AUTH_SECRET_WINDOW_MS).toISOString()
  print(`  The old AUTH_SECRET verifies until ${retiresAt}. Run \`npx nuxt-backend env rotate AUTH_SECRET${prod ? ' --prod --yes' : ''}\` then to retire it.`)
  warnOfLocalSecret(rootDir, prod, print)
  return { ...output, state: 'rotating', retiresAt }
}

/** `EMAIL_WEBHOOK_SECRET`: rotated at the provider by the deployment's own email sync, the new one stored. */
async function rotateEmailSecret(rootDir: string, { prod, dryRun }: Required<RotateOptions>, deps: Required<RotateDeps>, print: (line: string) => void): Promise<RotateReport> {
  const output: RotateReport = { name: 'EMAIL_WEBHOOK_SECRET', steps: [], state: 'unchanged' }
  const report = await deps.emailSync(rootDir, { prod, dryRun, rotateWebhookSecret: true })
  if (!report) throw refusal(noEmailSync(rootDir))
  if (report.key !== 'full') throw refusal(report.key === 'missing' ? 'EMAIL_API_KEY is not set on the deployment.' : 'EMAIL_API_KEY may only send: rotating the webhook\'s secret needs a full-access key.')
  if (!report.webhook.url || report.webhook.action === 'missing') throw refusal('The email provider has no webhook for the deployment\'s /email/events. Run `npx nuxt-backend email sync` to create it.')
  const description = 'rotate the webhook\'s signing secret at the email provider: it signs with the new and the old one for 24 hours'
  if (dryRun) {
    output.steps.push({ step: description, outcome: 'planned' }, { step: 'store the new secret on the deployment as EMAIL_WEBHOOK_SECRET', outcome: 'planned' })
  }
  else {
    if (!report.webhook.secret) throw refusal('The email provider did not return the new signing secret.')
    output.steps.push({ step: description, outcome: 'done' })
    await deps.setEnv(rootDir, 'EMAIL_WEBHOOK_SECRET', report.webhook.secret, prod)
    output.steps.push({ step: 'store the new secret on the deployment as EMAIL_WEBHOOK_SECRET', outcome: 'done' })
    output.state = 'rotated'
  }
  for (const entry of output.steps) print(`  ${entry.outcome.padEnd(8)} ${entry.step}`)
  return output
}

/** `BILLING_WEBHOOK_SECRET`: reset at the provider, `new,old` on the deployment, then the new alone. */
async function rotateBillingSecret(rootDir: string, { prod, dryRun }: Required<RotateOptions>, deps: Required<RotateDeps>, print: (line: string) => void): Promise<RotateReport | { report: RotateReport, person: string }> {
  const output: RotateReport = { name: 'BILLING_WEBHOOK_SECRET', steps: [], state: 'unchanged' }
  const step = (entry: RotateStep) => {
    output.steps.push(entry)
    print(`  ${entry.outcome.padEnd(8)} ${entry.step}`)
  }
  const old = parseSecretList(await deps.getEnv(rootDir, 'BILLING_WEBHOOK_SECRET', prod) ?? undefined)[0]
  if (!old) throw refusal('BILLING_WEBHOOK_SECRET is not set on the deployment: `npx nuxt-backend billing sync` stores the endpoint\'s secret there.')
  const provider = await deps.billingProvider(rootDir, prod)
  if (!rotatesWebhookSecret(provider)) {
    const label = PROVIDER_LABEL[provider]
    const set = `npx convex env set${prod ? ' --prod' : ''} BILLING_WEBHOOK_SECRET`
    step({
      step: `make a new signing secret for the endpoint in the ${label} dashboard`,
      outcome: 'manual',
      note: `${label}'s API makes none. Then set BILLING_WEBHOOK_SECRET to \`new,old\` (\`${set}\` asks for it), and to the new one alone once ${label} signs with it only`,
    })
    return { report: output, person: `${label} makes a webhook's new signing secret in its dashboard only: make one there, set BILLING_WEBHOOK_SECRET to \`new,old\` on the deployment (\`${set}\` asks for it, so no value is typed into a command line), then to the new one alone once ${label} signs with it only.` }
  }
  const steps = [
    'reset the endpoint\'s secret at the billing provider: it signs with the new one at once',
    'write `new,old` as BILLING_WEBHOOK_SECRET: a delivery signed before the reset still verifies',
    'write the new secret alone as BILLING_WEBHOOK_SECRET',
  ]
  if (dryRun) {
    for (const description of steps) step({ step: description, outcome: 'planned' })
    return output
  }
  const reset = await deps.resetBillingSecret(rootDir, prod)
  if ('refusal' in reset) throw refusal(reset.refusal)
  step({ step: steps[0]!, outcome: 'done' })
  await deps.setEnv(rootDir, 'BILLING_WEBHOOK_SECRET', `${reset.secret},${old}`, prod)
  step({ step: steps[1]!, outcome: 'done', note: 'a delivery refused in between is retried by the provider' })
  await deps.setEnv(rootDir, 'BILLING_WEBHOOK_SECRET', reset.secret, prod)
  step({ step: steps[2]!, outcome: 'done' })
  output.state = 'rotated'
  return output
}

/** Why `env rotate` will not run for `name`, or `null`. */
function rotateRefusal(name: string): string | null {
  if ((ROTATED_SECRETS as readonly string[]).includes(name)) return null
  const elsewhere = GUIDED_ELSEWHERE[name]
  return elsewhere ? `${name} keeps steps of its own: ${elsewhere}` : `${name} is no secret env rotate rotates. It takes ${ROTATED_SECRETS.join(', ')}.`
}

/** The seams, the real ones where a test gave none. */
function resolveDeps(deps: RotateDeps): Required<RotateDeps> {
  return {
    getEnv: deps.getEnv ?? deploymentValue,
    setEnv: deps.setEnv ?? ((dir, envName, value, isProd) => setDeploymentEnv(dir, envName, value, { prod: isProd })),
    runKeys: deps.runKeys ?? runKeys,
    staleInvites: deps.staleInvites ?? staleInvites,
    authenticators: deps.authenticators ?? authenticatorStore,
    emailSync: deps.emailSync ?? runEmailSync,
    billingProvider: deps.billingProvider ?? billingProvider,
    resetBillingSecret: deps.resetBillingSecret ?? resetBillingSecret,
    newSecret: deps.newSecret ?? generateAuthSecret,
    now: deps.now ?? Date.now,
  }
}

/** Each secret's rotation. */
const ROTATIONS: Readonly<Record<RotatedSecret, (...args: Parameters<typeof rotateAuthSecret>) => ReturnType<typeof rotateBillingSecret>>> = {
  AUTH_SECRET: rotateAuthSecret,
  EMAIL_WEBHOOK_SECRET: rotateEmailSecret,
  BILLING_WEBHOOK_SECRET: rotateBillingSecret,
}

/** Run `env rotate` end to end: what it did, and the step it leaves to a person when the provider makes a secret in its dashboard only. */
export async function runRotate(rootDir: string, name: string, options: RotateOptions, print: (line: string) => void, deps: RotateDeps = {}): Promise<{ data: RotateReport, errors: Failure[] }> {
  const prod = options.prod === true
  const refused = rotateRefusal(name)
  if (refused) throw refusal(refused)
  const flags = { prod, dryRun: options.dryRun === true, retire: options.retire === true }
  print(`[nuxt-backend] env rotate ${name} → ${prod ? 'production' : 'the dev deployment'}${flags.dryRun ? ' — dry run' : ''}`)
  const rotated = await ROTATIONS[name as RotatedSecret](rootDir, flags, resolveDeps(deps), print)
  return 'person' in rotated
    ? { data: rotated.report, errors: [{ code: 'rotate-by-hand', message: rotated.person, fix: `npx nuxt-backend open billing${prod ? ' --prod' : ''}`, kind: 'person' }] }
    : { data: rotated, errors: [] }
}

export const envRotate = withContract('env rotate', {
  sideEffects: ['writes the dev deployment', 'writes provider accounts'],
  byFlag: { '--prod --yes': ['writes production', 'writes provider accounts'] },
  data: '`{ name, steps: [{ step, outcome, note? }], state, retiresAt? }`: `outcome` is `done`, `planned`, `skipped` or `manual`, and `state` `rotating`, `rotated` or `unchanged`; values never appear',
  exitCodes: {
    3: 'the provider makes a new webhook secret in its dashboard only (Stripe, Dodo, Creem): the `manual` step says how',
  },
}, {
  meta: { name: 'rotate', description: 'Rotate AUTH_SECRET, EMAIL_WEBHOOK_SECRET or BILLING_WEBHOOK_SECRET with no downtime: the new value beside the old, then the old retired' },
  args: {
    name: { type: 'positional', description: 'The secret: AUTH_SECRET, EMAIL_WEBHOOK_SECRET or BILLING_WEBHOOK_SECRET', required: true },
    prod: { type: 'boolean', description: 'Rotate production\'s secret', default: false },
    retire: { type: 'boolean', description: 'AUTH_SECRET, after a leak: make a new value and end every other now, not after the 30-day window', default: false },
  },
  run: ({ args, rootDir, dryRun, print }): Promise<Outcome<RotateReport>> => runRotate(rootDir, args.name, { prod: args.prod, dryRun, retire: args.retire }, print),
})
