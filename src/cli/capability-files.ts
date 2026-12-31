import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addBackendOption, type BackendImport, importLine } from '../backend-edit'
import { BACKEND_FILE, backendFileOf, setsOption } from '../backend-file'
import { CAPABILITIES, type CapabilityName, renderEnvExample } from '../convex/core/capabilities'
import { listedEnvNames } from '../env-example'
import { resolveFunctionsDir } from '../functions-dir'
import { readTextIfPresent } from '../source-text'
import { renderGenerated } from './billing/generated'
import { STARTER_CATALOG_NAMES, STARTER_CATALOGS, type StarterCatalogName } from './billing/starter-catalogs'
import { type Failure, refusal } from './failure'

// The files a capability cannot do without, written by `add`, by
// `init --catalog` and by the module's install step.

/** Writes one of the app's files, unless it holds that text already. */
export type Write = (file: string, text: string) => void

/** A {@link Write} into `rootDir`: `wrote` hears of each file, and with `dryRun` nothing is written. */
export function fileWriter(rootDir: string, wrote: (file: string) => void, { dryRun = false } = {}): Write {
  return (file, text) => {
    if (readTextIfPresent(join(rootDir, file)) === text) return
    wrote(file)
    if (!dryRun) writeFileSync(join(rootDir, file), text)
  }
}

/** The env names a capability reads from the app's developer, as `.env.example` lists them. */
export function envNamesOf(capability: CapabilityName): string[] {
  return listedEnvNames(renderEnvExample()).filter(name => (CAPABILITIES[capability].env as readonly string[]).includes(name))
}

/** The names `.env.example` lacks for a capability, added commented out under its title. */
export function listEnvNames(rootDir: string, capability: CapabilityName, write: Write): void {
  const text = readTextIfPresent(join(rootDir, '.env.example')) ?? ''
  const missing = envNamesOf(capability).filter(name => !listedEnvNames(text).includes(name))
  if (missing.length > 0) write('.env.example', `${text.trimEnd()}${text.trim() ? '\n\n' : ''}# ── ${CAPABILITIES[capability].title} ──\n${missing.map(name => `# ${name}=`).join('\n')}\n`)
}

/** What billing adds to `defineBackend`, and the two modules it reads. */
const BILLING_OPTION = { path: [], key: 'billing', text: 'billing: { catalog, products }' }
const BILLING_IMPORTS: readonly BackendImport[] = [
  { name: 'catalog', from: './billing.catalog' },
  { name: 'products', from: './billing.generated', named: true },
]

/** The app's catalog, relative to its root. */
const catalogFileOf = (rootDir: string): string => `${resolveFunctionsDir(rootDir)}/billing.catalog.ts`

/** Whether the app sells already, or is about to: `backend.ts` sets `billing`, or a catalog is written. */
export async function hasBilling(rootDir: string): Promise<boolean> {
  return existsSync(join(rootDir, catalogFileOf(rootDir))) || setsOption(await backendFileOf(rootDir), 'billing') === true
}

/** The first catalog `--catalog` names, checked; `undefined` without the flag. */
export function givenCatalog(catalog: string | undefined): StarterCatalogName | undefined {
  if (catalog === undefined) return undefined
  const name = STARTER_CATALOG_NAMES.find(known => known === catalog)
  if (!name) throw refusal(`--catalog takes ${STARTER_CATALOG_NAMES.join(', ')}, not "${catalog}".`, { code: 'usage' })
  return name
}

/** What became of `billing.catalog.ts`: a first catalog written, that catalog there already, or the app's own kept. */
export type CatalogAction = 'written' | 'current' | 'kept'

/**
 * Billing's own files: the first catalog called `name`, where the app has
 * none (one it has is never written over), the id map `billing sync` fills,
 * and the option in `backend.ts`. `byHand` names what is left to do when
 * that file has a shape this cannot edit.
 */
export async function writeBilling(rootDir: string, name: StarterCatalogName, write: Write): Promise<{ catalog: CatalogAction, byHand: Failure[] }> {
  const functionsDir = resolveFunctionsDir(rootDir)
  const catalogFile = catalogFileOf(rootDir)
  const { text } = STARTER_CATALOGS[name]
  const own = readTextIfPresent(join(rootDir, catalogFile))
  const catalog = own === undefined ? 'written' : own === text ? 'current' : 'kept'
  if (catalog === 'written') write(catalogFile, text)
  if (!existsSync(join(rootDir, functionsDir, 'billing.generated.ts'))) write(`${functionsDir}/billing.generated.ts`, renderGenerated({}))
  if (setsOption(await backendFileOf(rootDir), 'billing')) return { catalog, byHand: [] }
  const file = `${functionsDir}/${BACKEND_FILE}`
  const edited = await addBackendOption(readFileSync(join(rootDir, file), 'utf8'), BILLING_OPTION, BILLING_IMPORTS)
  if (edited === false) {
    return { catalog, byHand: [{ code: 'backend-by-hand', message: `${file} is not in a shape this command edits. Add \`${BILLING_OPTION.text}\` to defineBackend, with \`${BILLING_IMPORTS.map(importLine).join('; ')}\`.`, kind: 'person' }] }
  }
  write(file, edited)
  return { catalog, byHand: [] }
}

/** What to say when the catalog someone asked for was not written, over one the app has. */
export const keptCatalog = (rootDir: string, name: StarterCatalogName): string =>
  `Kept ${catalogFileOf(rootDir)}: it is yours. To start over with the ${name} catalog, delete it and run this again.`

/** Turn billing on in a project that setup has just written, with the first catalog called `name`: each file printed as it is written, as setup prints its own. */
export async function startBilling(rootDir: string, name: StarterCatalogName, print: (line: string) => void): Promise<{ catalog: CatalogAction, files: string[], byHand: Failure[] }> {
  const files: string[] = []
  const write = fileWriter(rootDir, (file) => {
    const edits = existsSync(join(rootDir, file))
    if (!edits) files.push(file)
    print(`[nuxt-backend] ${edits ? 'Added billing to' : 'Created'} ${file}`)
  })
  const { catalog, byHand } = await writeBilling(rootDir, name, write)
  listEnvNames(rootDir, 'billing', write)
  if (catalog === 'kept') print(`[nuxt-backend] ${keptCatalog(rootDir, name)}`)
  return { catalog, files, byHand }
}
