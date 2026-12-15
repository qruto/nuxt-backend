import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addBackendOption, type BackendImport, importLine } from '../backend-edit'
import { BACKEND_FILE, backendFileOf, setsOption } from '../backend-file'
import { CAPABILITIES, CAPABILITY_NAMES, type CapabilityName, type CapabilityState, renderEnvExample } from '../convex/core/capabilities'
import { BILLING_PROVIDER_NAMES } from '../convex/billing/providers/types'
import { readEnvFiles } from '../deployment'
import { diagnose, doctorOutcome } from '../diagnostics/engine'
import { listedEnvNames } from '../env-example'
import { resolveFunctionsDir } from '../functions-dir'
import { onLayout06 } from '../layout'
import { readTextIfPresent } from '../source-text'
import { renderGenerated } from './billing/generated'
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
}

/** Writes one of the app's files, unless it holds that text already. */
type Write = (file: string, text: string) => void

/** A first catalog: credits, a free plan, a paid one and a pack. */
const STARTER_CATALOG = `import { defineCatalog } from 'nuxt-backend/billing'

// What the app sells, prices in cents. \`npx nuxt-backend billing sync\` makes it
// at the billing provider and writes the ids to billing.generated.ts.
// https://nuxt-backend.dev/docs/build/billing/catalog
export default defineCatalog({
  meters: { credits: {} },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 50 } },
    pro: { name: 'Pro', prices: { month: 1200, year: 12000 }, credits: { meter: 'credits', units: 500 } },
  },
  packs: {
    credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 } },
  },
})
`

/** What `billing` adds to `defineBackend`, and the two modules it reads. */
const BILLING_OPTION = { path: [], key: 'billing', text: 'billing: { catalog, products }' }
const BILLING_IMPORTS: readonly BackendImport[] = [
  { name: 'catalog', from: './billing.catalog' },
  { name: 'products', from: './billing.generated', named: true },
]

/** Billing's own files: the catalog, the id map `billing sync` fills, and the option in backend.ts; what is left to do by hand when that file has a shape this cannot edit. */
async function addBilling(rootDir: string, write: Write): Promise<Failure[]> {
  const functionsDir = resolveFunctionsDir(rootDir)
  for (const [file, text] of [['billing.catalog.ts', STARTER_CATALOG], ['billing.generated.ts', renderGenerated({})]] as const) {
    if (!existsSync(join(rootDir, functionsDir, file))) write(`${functionsDir}/${file}`, text)
  }
  if (setsOption(await backendFileOf(rootDir), 'billing')) return []
  const file = `${functionsDir}/${BACKEND_FILE}`
  const edited = await addBackendOption(readFileSync(join(rootDir, file), 'utf8'), BILLING_OPTION, BILLING_IMPORTS)
  if (edited === false) {
    return [{ code: 'backend-by-hand', message: `${file} is not in a shape this command edits. Add \`${BILLING_OPTION.text}\` to defineBackend, with \`${BILLING_IMPORTS.map(importLine).join('; ')}\`.`, kind: 'person' }]
  }
  write(file, edited)
  return []
}

/** `.env.example` with the names it lacks, commented out, under the capability's title. */
function withEnvNames(text: string, capability: CapabilityName, names: readonly string[]): string {
  const missing = names.filter(name => !listedEnvNames(text).includes(name))
  if (missing.length === 0) return text
  return `${text.trimEnd()}${text.trim() ? '\n\n' : ''}# ── ${CAPABILITIES[capability].title} ──\n${missing.map(name => `# ${name}=`).join('\n')}\n`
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
  data: '`{ capability, state, files, env: [{ name, set }] }`: `state` is `live`, `test`, `missing` or `failing`, `files` those it wrote, and `set` whether a name is set here; values never appear',
  exitCodes: {
    0: 'the capability is live or test, or its secret is set here and waits for `env push`',
    1: 'one of the capability\'s checks failed',
    3: 'it waits on a secret, or a step, only a person can give',
  },
}, {
  meta: { name: 'add', description: 'Turn a capability on: write its config, its env names and the files it cannot do without, then run doctor --only for it. Safe to run again. A secret is never a flag: add names the one to put in .env.local' },
  args: {
    'capability': { type: 'positional', description: CAPABILITY_NAMES.join(', '), required: true },
    'provider': { type: 'string', description: `With billing: ${BILLING_PROVIDER_NAMES.join(', ')} (polar without it), written to .env.local as BILLING_PROVIDER` },
    'from': { type: 'string', description: 'With email: the sender, "Acme <hello@example.com>", written to .env.local as EMAIL_FROM' },
    'dry-run': { type: 'boolean', description: 'Name the files it would write, write none, and run the checks', default: false },
  },
  async run({ args, rootDir, dryRun, print }): Promise<Outcome<AddReport>> {
    const capability = CAPABILITY_NAMES.find(name => name === args.capability)
    if (!capability) throw refusal(`"${args.capability}" is not a capability. Capabilities: ${CAPABILITY_NAMES.join(', ')}.`, { code: 'usage' })
    const given = givenValue(capability, args)
    const functionsDir = resolveFunctionsDir(rootDir)
    if (!existsSync(join(rootDir, functionsDir, BACKEND_FILE))) {
      throw new CommandFailure({ code: 'not-set-up', message: `there is no ${functionsDir}/${BACKEND_FILE} to add ${capability} to.`, fix: onLayout06(rootDir) ? 'npx nuxt-backend upgrade' : 'npx nuxt-backend init', kind: 'refused' })
    }

    const files: string[] = []
    const write: Write = (file, text) => {
      if (readTextIfPresent(join(rootDir, file)) === text) return
      files.push(file)
      print(`[nuxt-backend] add ${capability}: ${dryRun ? 'would write' : 'wrote'} ${file}`)
      if (!dryRun) writeFileSync(join(rootDir, file), text)
    }
    const byHand = capability === 'billing' ? await addBilling(rootDir, write) : []
    const listed = listedEnvNames(renderEnvExample()).filter(name => (CAPABILITIES[capability].env as readonly string[]).includes(name))
    write('.env.example', withEnvNames(readTextIfPresent(join(rootDir, '.env.example')) ?? '', capability, listed))
    if (given) write('.env.local', withEnvValue(readTextIfPresent(join(rootDir, '.env.local')) ?? '', given.name, given.value))

    const diagnosis = await diagnose(rootDir, { prod: false, only: [capability] })
    const { deployment, errors, next } = doctorOutcome(diagnosis, { prod: false })
    const status = diagnosis.report.capabilities[0]!
    const env = { ...readEnvFiles(rootDir), ...process.env }
    const waits = waitsOn(capability, status, env)
    print(`[nuxt-backend] add ${capability}: ${status.state}, ${status.reason}`)
    return {
      deployment,
      data: { capability, state: status.state, files, env: listed.map(name => ({ name, set: Boolean(env[name]) })) },
      errors: [...errors, ...byHand, ...waits.errors],
      next: [...next, ...waits.next],
    }
  },
})
