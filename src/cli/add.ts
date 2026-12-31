import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { BACKEND_FILE } from '../backend-file'
import { CAPABILITY_NAMES, type CapabilityName, type CapabilityState } from '../convex/core/capabilities'
import { BILLING_PROVIDER_NAMES } from '../convex/billing/providers/types'
import { readEnvFiles } from '../deployment'
import { diagnose, doctorOutcome } from '../diagnostics/engine'
import { resolveFunctionsDir } from '../functions-dir'
import { readTextIfPresent } from '../source-text'
import { STARTER_CATALOG_NAMES } from './billing/starter-catalogs'
import { type CatalogAction, envNamesOf, fileWriter, givenCatalog, keptCatalog, listEnvNames, writeBilling } from './capability-files'
import { type Outcome, withContract } from './contract'
import { CommandFailure, type Failure, refusal } from './failure'

/** What `add` did for a capability, and how it stands now. */
export interface AddReport {
  /** The capability added. */
  capability: CapabilityName
  /** The capability's state, as `doctor` reports it. */
  state: CapabilityState
  /** The files written, or under `--dry-run` to write, relative to the app's root: none on a second run. */
  files: string[]
  /** The env names the capability reads from you, and whether each is set here (`.env`, `.env.local`, the shell). Never a value. */
  env: Array<{ name: string, set: boolean }>
  /** With billing, what became of `billing.catalog.ts`: a first catalog `written`, that one `current` already, or the app's own `kept`. */
  catalog: CatalogAction | null
}

/** A dotenv file's text with `name` set to `value`: in place of the line that sets it, else as a new one. */
function withEnvValue(text: string, name: string, value: string): string {
  const line = `${name}=${/^[\w@.+-]+$/.test(value) ? value : `"${value}"`}`
  const set = new RegExp(`^[\\t ]*(?:export[\\t ]+)?${name}[\\t ]*=.*$`, 'm')
  if (set.test(text)) return text.replace(set, () => line)
  return `${text}${!text || text.endsWith('\n') ? '' : '\n'}${line}\n`
}

/** The value a flag gives an env name, checked: a flag the capability has no use for, or a value it does not know, is refused. */
function givenValue(capability: CapabilityName, { provider, from }: { provider?: string, from?: string }): { name: string, value: string } | undefined {
  if (provider !== undefined && capability !== 'billing') throw refusal(`--provider names the billing provider: ${capability} has none to pick.`, { code: 'usage' })
  if (from !== undefined && capability !== 'email') throw refusal(`--from is the address email comes from: ${capability} sends none.`, { code: 'usage' })
  if (provider !== undefined) {
    if (!(BILLING_PROVIDER_NAMES as readonly string[]).includes(provider)) throw refusal(`--provider takes ${BILLING_PROVIDER_NAMES.join(', ')}, not "${provider}".`, { code: 'usage' })
    return { name: 'BILLING_PROVIDER', value: provider }
  }
  if (from === undefined) return undefined
  if (!/^[^@"\r\n]*@[^"\r\n]+$/.test(from)) throw refusal('--from takes an address, or a name and one: --from "Acme <hello@example.com>".', { code: 'usage' })
  return { name: 'EMAIL_FROM', value: from }
}

/** The secret a capability waits on: only a person has it, so it is named, and never a flag. */
const SECRETS: Partial<Record<CapabilityName, { name: string, code: string, fix: string | null, then: readonly string[] }>> = {
  billing: { name: 'BILLING_ACCESS_TOKEN', code: 'billing-access', fix: 'npx nuxt-backend open billing', then: ['npx nuxt-backend billing sync'] },
  email: { name: 'EMAIL_API_KEY', code: 'email-transport', fix: 'npx nuxt-backend open email', then: ['npx nuxt-backend email sync'] },
  monitoring: { name: 'MONITORING_DSN', code: 'monitoring-dsn', fix: null, then: [] },
}

/** What turns on a capability that reads missing, where that is another command. */
const TURNS_ON: Partial<Record<CapabilityName, string>> = {
  auth: 'npx nuxt-backend dev',
  data: 'npx nuxt-backend dev',
  jobs: 'npx nuxt-backend dev',
  notifications: 'npx nuxt-backend env push',
  ai: 'npx nuxt-backend add billing',
  analytics: 'npx nuxt-backend add billing',
}

/** What the capability still waits on, and what to run once nothing does. */
function waitsOn(capability: CapabilityName, { state, reason }: { state: CapabilityState, reason: string }, env: Record<string, string | undefined>): { errors: Failure[], next: string[] } {
  const secret = SECRETS[capability]
  if (state !== 'missing' && !(secret && env[secret.name])) return { errors: [], next: [] }
  if (secret && env[secret.name]) return { errors: [], next: ['npx nuxt-backend env push', ...secret.then] }
  const fix = secret ? secret.fix : TURNS_ON[capability] ?? null
  return { errors: [{ code: secret?.code ?? `${capability}-missing`, message: secret ? `${secret.name} is not set: put it in .env.local.` : `${capability} is missing: ${reason}.`, fix, kind: 'person' }], next: [] }
}

export const add = withContract('add', {
  sideEffects: ['writes project files'],
  data: '`{ capability, state, files, env: [{ name, set }], catalog }`. `state` is `live`, `test`, `missing` or `failing`. `files` lists the files it wrote, and `set` says whether a name is set here. Values never appear. `catalog` is what became of the catalog with `billing`: `written`, `current` or `kept`, and null otherwise',
  exitCodes: {
    0: 'the capability is `live` or `test`, or its secret is set here and still needs `env push`',
    1: 'one of the capability\'s checks failed',
    3: 'it needs a secret, or a step, that only a person can give',
  },
}, {
  meta: { name: 'add', description: 'Turn a capability on: write its config, its env names and the files it cannot do without, then run doctor --only for it. Safe to run again. A secret is never a flag: add names the one to put in .env.local' },
  args: {
    'capability': { type: 'positional', description: CAPABILITY_NAMES.join(', '), required: true },
    'catalog': { type: 'string', description: `With billing: the first catalog to write, by what the app sells: ${STARTER_CATALOG_NAMES.join(', ')} (ai-credits without it). A catalog the app has is kept` },
    'provider': { type: 'string', description: `With billing: ${BILLING_PROVIDER_NAMES.join(', ')} (polar without it), written to .env.local as BILLING_PROVIDER` },
    'from': { type: 'string', description: 'With email: the sender, "Acme <hello@example.com>", written to .env.local as EMAIL_FROM' },
    'dry-run': { type: 'boolean', description: 'Name the files it would write, write none, and run the checks', default: false },
  },
  async run({ args, rootDir, dryRun, print }): Promise<Outcome<AddReport>> {
    const capability = CAPABILITY_NAMES.find(name => name === args.capability)
    if (!capability) throw refusal(`"${args.capability}" is not a capability. Capabilities: ${CAPABILITY_NAMES.join(', ')}.`, { code: 'usage' })
    const given = givenValue(capability, args)
    const wanted = givenCatalog(args.catalog)
    if (wanted && capability !== 'billing') throw refusal(`--catalog names what the app sells: ${capability} has no catalog.`, { code: 'usage' })
    const functionsDir = resolveFunctionsDir(rootDir)
    if (!existsSync(join(rootDir, functionsDir, BACKEND_FILE))) {
      throw new CommandFailure({ code: 'not-set-up', message: `there is no ${functionsDir}/${BACKEND_FILE} to add ${capability} to.`, fix: 'npx nuxt-backend init', kind: 'refused' })
    }

    const files: string[] = []
    const write = fileWriter(rootDir, (file) => {
      files.push(file)
      print(`[nuxt-backend] add ${capability}: ${dryRun ? 'would write' : 'wrote'} ${file}`)
    }, { dryRun })
    const billing = capability === 'billing' ? await writeBilling(rootDir, wanted ?? 'ai-credits', write) : undefined
    if (wanted && billing?.catalog === 'kept') print(`[nuxt-backend] add billing: ${keptCatalog(rootDir, wanted)}`)
    listEnvNames(rootDir, capability, write)
    if (given) write('.env.local', withEnvValue(readTextIfPresent(join(rootDir, '.env.local')) ?? '', given.name, given.value))

    const diagnosis = await diagnose(rootDir, { prod: false, only: [capability] })
    const { deployment, errors, next } = doctorOutcome(diagnosis, { prod: false })
    const status = diagnosis.report.capabilities[0]!
    const env = { ...readEnvFiles(rootDir), ...process.env }
    const waits = waitsOn(capability, status, env)
    print(`[nuxt-backend] add ${capability}: ${status.state}, ${status.reason}`)
    return {
      deployment,
      data: { capability, state: status.state, files, env: envNamesOf(capability).map(name => ({ name, set: Boolean(env[name]) })), catalog: billing?.catalog ?? null },
      errors: [...errors, ...billing?.byHand ?? [], ...waits.errors],
      next: [...next, ...waits.next],
    }
  },
})
