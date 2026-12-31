/**
 * The `provider/model` ids an app's backend names: what `doctor` reads to
 * tell which route they take (the Convex AI Gateway, or the Vercel AI Gateway
 * with `AI_GATEWAY_API_KEY`) and whether one is ready. A model is named in
 * a `model` option (the `ai` key of `defineBackend`, an action, a stream) or a `ctx.model()` call,
 * as a string literal; a model object of the app's own carries its provider's
 * key and needs none.
 *
 * A read of the source rather than of the deployment: a deployed function
 * cannot be asked which model it would call without calling it.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { definesWithAi, sourceFiles } from './backend-sources'
// `model: 'openai/gpt-5-mini'` or `model('openai/gpt-5-mini')`, with the
// runtime's own id pattern: an id it accepts is one read here.
import { NAMED_MODEL } from './convex/ai/model-id'
import { resolveFunctionsDir } from './functions-dir'
import { readTextIfPresent } from './source-text'

/**
 * A string literal or a comment, whichever starts first: strings are read
 * whole, so a `//` or `/*` inside one (a URL, a glob) starts no comment.
 */
const STRINGS_AND_COMMENTS = /(['"`])(?:\\[\s\S]|(?!\1)[^\\])*\1|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g

/** The model ids `code` names, comments left out. */
export function modelIdsIn(code: string): string[] {
  const uncommented = code.replace(STRINGS_AND_COMMENTS, token => token.startsWith('/') ? '' : token)
  return [...uncommented.matchAll(NAMED_MODEL)].map(([, , id]) => id!)
}

/** The source of each file of the backend in `rootDir`. */
function backendSources(rootDir: string): string[] {
  return sourceFiles(join(rootDir, resolveFunctionsDir(rootDir))).map(file => readTextIfPresent(file) ?? '')
}

/** Every `provider/model` id the backend in `rootDir` names, once each, sorted. */
export function namedModels(rootDir: string): string[] {
  const ids = new Set(backendSources(rootDir).flatMap(modelIdsIn))
  return [...ids].sort()
}

/** `defineBackend({ ai: { inferenceRegion: 'eu' } })`, as a literal: the region every call is pinned to. */
const INFERENCE_REGION = /\binferenceRegion\s*:\s*(['"`])([a-z]+)\1/

/** The inference region the backend in `rootDir` pins its model calls to, when it names one. */
export function pinnedRegion(rootDir: string): string | undefined {
  for (const code of backendSources(rootDir)) {
    const match = INFERENCE_REGION.exec(code.replace(STRINGS_AND_COMMENTS, token => token.startsWith('/') ? '' : token))
    if (match) return match[2]
  }
  return undefined
}

/** A gateway `defineBackend({ ai: { gateway } })` may name. */
export type NamedGateway = 'convex' | 'vercel'

/** What a list of gateways holds: quoted names, and commas between them. */
const GATEWAY_LIST = /^\s*(?:(['"`])(?:convex|vercel)\1\s*(?:,\s*)?)+$/
const GATEWAY_NAME = /['"`](convex|vercel)['"`]/g
/** One quoted gateway name, whole. */
const GATEWAY_LITERAL = /^(['"`])(convex|vercel)\1$/

/**
 * `code` twice, each the same length so an index points at the same
 * character in both: `plain` with comments blanked, `bare` with the
 * insides of strings blanked too, where only the code's structure is left.
 */
function blanked(code: string): { plain: string, bare: string } {
  const spaces = (token: string) => token.replace(/[^\n]/g, ' ')
  const plain = code.replace(STRINGS_AND_COMMENTS, token => token.startsWith('/') ? spaces(token) : token)
  const bare = code.replace(STRINGS_AND_COMMENTS, token => token.startsWith('/') ? spaces(token) : token[0] + spaces(token.slice(1, -1)) + token.at(-1))
  return { plain, bare }
}

const OPEN = '([{'
const CLOSE = ')]}'

/** The index of the bracket that closes the one at `at`, in `bare`; `-1` when none does. */
function closing(bare: string, at: number): number {
  let depth = 0
  for (let index = at; index < bare.length; index++) {
    if (OPEN.includes(bare[index]!)) depth++
    else if (CLOSE.includes(bare[index]!) && --depth === 0) return index
  }
  return -1
}

/** The top-level parts of a bracketed span of `bare` (`from` and `to` the brackets), split at its commas. */
function topLevelParts(bare: string, from: number, to: number): Array<[number, number]> {
  const parts: Array<[number, number]> = []
  let depth = 0
  let start = from + 1
  for (let index = from + 1; index < to; index++) {
    const char = bare[index]!
    if (OPEN.includes(char)) depth++
    else if (CLOSE.includes(char)) depth--
    else if (char === ',' && depth === 0) {
      parts.push([start, index])
      start = index + 1
    }
  }
  if (bare.slice(start, to).trim()) parts.push([start, to])
  return parts
}

/** A gateway order as the `ai` key was given it, or `'unread'` when doctor cannot read it as a literal. */
type ReadOrder = NamedGateway[] | 'unread' | undefined

/** A property's key as written: quoted or not, before its value (`:`) or alone (the shorthand). */
const PROPERTY_KEY = /^(['"`]?)([\w$]+)\1\s*(:|$)/

/** A property's value: where it starts, `'shorthand'` for `{ ai }`, `'unread'` when the object may hold it unseen, `undefined` when it does not hold it. */
type ReadProperty = number | 'shorthand' | 'unread' | undefined

/**
 * One property of the object literal that opens at `start` (its `{`).
 * `'unread'` when there is no object literal there, or when it spreads in
 * anything but the generated `config`, whose keys are known.
 */
function propertyAt(plain: string, bare: string, start: number, name: string): ReadProperty {
  if (bare[start] !== '{') return 'unread'
  let value: ReadProperty
  for (const [from, to] of topLevelParts(bare, start, closing(bare, start))) {
    const text = bare.slice(from, to).trim()
    if (text === '...config') continue
    if (text.startsWith('...')) return 'unread'
    // The key read off `plain`, where a quoted key keeps its name.
    const key = PROPERTY_KEY.exec(plain.slice(from, to).trimStart())
    if (key?.[2] !== name) continue
    const at = from + (bare.slice(from, to).length - bare.slice(from, to).trimStart().length) + key[0].length
    value = key[3] ? at + (bare.slice(at).length - bare.slice(at).trimStart().length) : 'shorthand'
  }
  return value
}

/** A `defineBackend(` call, to where its options start. */
const DEFINE_BACKEND_CALL = /\bdefineBackend\s*\(\s*/g

/** The `ai` key of each `defineBackend(…)` call in a file; the generated `config` passed alone sets none. */
function aiKeys(plain: string, bare: string): ReadProperty[] {
  return [...bare.matchAll(DEFINE_BACKEND_CALL)].map((call) => {
    const start = call.index + call[0].length
    return /^(?:config\s*)?\)/.test(bare.slice(start)) ? undefined : propertyAt(plain, bare, start, 'ai')
  })
}

/** The property at `path` under the `ai` key; `'unread'` when an object on the way there is not written out. */
function optionAt(plain: string, bare: string, ai: ReadProperty, path: readonly string[]): ReadProperty {
  return path.reduce<ReadProperty>((at, name) => {
    if (typeof at !== 'number') return at === undefined ? undefined : 'unread'
    return propertyAt(plain, bare, at, name)
  }, ai)
}

/**
 * One option under the `ai` key, as written: its value's source,
 * `undefined` when the key or the option is left out, or `'unread'` when
 * either is given as anything but an object literal and a value in it (a
 * variable, a spread, the shorthand `{ gateway }`).
 */
function aiOption(plain: string, bare: string, ai: ReadProperty, name: 'gateway' | 'routes'): string | 'unread' | undefined {
  const at = optionAt(plain, bare, ai, [name])
  if (typeof at !== 'number') return at === undefined ? undefined : 'unread'
  return plain.slice(at, valueEnd(bare, at)).trim()
}

/**
 * The order an `ai` key names: `undefined` when it leaves `gateway` out,
 * `'unread'` when doctor cannot read it ({@link aiOption}) or `gateway` is
 * anything but a quoted name or a list of them (a variable, an empty list).
 */
function orderOf(plain: string, bare: string, ai: ReadProperty): ReadOrder {
  const value = aiOption(plain, bare, ai, 'gateway')
  if (value === undefined || value === 'unread') return value
  const single = GATEWAY_LITERAL.exec(value)
  if (single) return [single[2] as NamedGateway]
  if (value.startsWith('[') && value.endsWith(']') && GATEWAY_LIST.test(value.slice(1, -1))) return [...new Set([...value.matchAll(GATEWAY_NAME)].map(([, name]) => name as NamedGateway))]
  return 'unread'
}

/**
 * The gateways the backend in `rootDir` sends its model ids through, in
 * order, read off `defineBackend({ ai: { gateway } })`: `undefined` when it
 * names none (the default order), `'unread'` when doctor cannot read it as a
 * literal (see {@link orderOf}) or two calls name different orders.
 */
export function chosenGateways(rootDir: string): NamedGateway[] | 'unread' | undefined {
  const orders: ReadOrder[] = []
  for (const code of backendSources(rootDir)) {
    const { plain, bare } = blanked(code)
    orders.push(...aiKeys(plain, bare).map(ai => orderOf(plain, bare, ai)))
  }
  if (orders.includes('unread')) return 'unread'
  const named = new Set(orders.map(order => (order as NamedGateway[] | undefined)?.join(',') ?? 'convex,vercel'))
  if (named.size > 1) return 'unread'
  return orders.find(order => order !== undefined) as NamedGateway[] | undefined
}

/** The end of the value that starts at `from` in `bare`: the comma or closing bracket at its own depth. */
function valueEnd(bare: string, from: number): number {
  let depth = 0
  for (let index = from; index < bare.length; index++) {
    const char = bare[index]!
    if (OPEN.includes(char)) depth++
    else if (CLOSE.includes(char) && depth-- === 0) return index
    else if (char === ',' && depth === 0) return index
  }
  return bare.length
}

/**
 * Whether the backend in `rootDir` checks images with the safety classifier:
 * `images` inside an `ai.moderate(…)` or `ai.requireSafe(…)` call, or in a
 * `moderate` option of an action, a stream or a job.
 */
export function checksImages(rootDir: string): boolean {
  return backendSources(rootDir).some((code) => {
    const { bare } = blanked(code)
    for (const match of bare.matchAll(/\b(?:moderate|requireSafe)\s*([(:])/g)) {
      const at = match.index + match[0].length - 1
      const end = match[1] === '(' ? closing(bare, at) : valueEnd(bare, at + 1)
      if (/\bimages\b/.test(bare.slice(at, end < 0 ? bare.length : end))) return true
    }
    return false
  })
}

/** Whether the backend in `rootDir` names its own safety classifier: `defineBackend({ ai: { moderation: { model } } })`. */
export function namesModerationModel(rootDir: string): boolean {
  return backendSources(rootDir).some((code) => {
    const { bare } = blanked(code)
    for (const match of bare.matchAll(/\bmoderation\s*:\s*\{/g)) {
      const open = match.index + match[0].length - 1
      if (/\bmodel\b/.test(bare.slice(open, closing(bare, open)))) return true
    }
    return false
  })
}

/** One route: a quoted id or pattern, and a quoted gateway or a list of them. */
const ROUTE_ENTRY = /\s*(['"`])([^'"`/]+\/[^'"`]+)\1\s*:\s*(?:(['"`])(convex|vercel)\3|\[([^\]]*)\])\s*(?:,|$)/y

/** A routes map's entries, when it holds nothing but literal routes. */
function routeEntries(body: string): Record<string, NamedGateway[]> | undefined {
  const routes: Record<string, NamedGateway[]> = {}
  ROUTE_ENTRY.lastIndex = 0
  while (ROUTE_ENTRY.lastIndex < body.length && body.slice(ROUTE_ENTRY.lastIndex).trim() !== '') {
    const at = ROUTE_ENTRY.lastIndex
    const match = ROUTE_ENTRY.exec(body)
    if (!match || match.index !== at || (match[5] !== undefined && !GATEWAY_LIST.test(match[5]))) return undefined
    const names = match[4] ? [match[4]] : [...match[5]!.matchAll(GATEWAY_NAME)].map(([, name]) => name!)
    routes[match[2]!] = [...new Set(names as NamedGateway[])]
  }
  return Object.keys(routes).length === 0 ? undefined : routes
}

/** The routes an `ai` key names: a literal map read, none, or `'unread'`. */
function routesOf(plain: string, bare: string, ai: ReadProperty): Record<string, NamedGateway[]> | 'unread' | undefined {
  const value = aiOption(plain, bare, ai, 'routes')
  if (value === undefined || value === 'unread') return value
  if (!value.startsWith('{') || !value.endsWith('}')) return 'unread'
  const body = value.slice(1, -1)
  if (body.trim() === '') return undefined
  return routeEntries(body) ?? 'unread'
}

/**
 * The gateway orders the backend in `rootDir` gives some models
 * (`defineBackend({ ai: { routes } })`): `undefined` when it names none,
 * `'unread'` when it names them as anything but a literal map (a
 * constant, the shorthand `{ routes }`, a computed key) or two calls differ.
 */
export function chosenRoutes(rootDir: string): Record<string, NamedGateway[]> | 'unread' | undefined {
  const found: Array<Record<string, NamedGateway[]> | 'unread' | undefined> = []
  for (const code of backendSources(rootDir)) {
    const { plain, bare } = blanked(code)
    found.push(...aiKeys(plain, bare).map(ai => routesOf(plain, bare, ai)))
  }
  if (found.includes('unread')) return 'unread'
  const named = found.filter((routes): routes is Record<string, NamedGateway[]> => routes !== undefined)
  if (new Set(named.map(routes => JSON.stringify(routes))).size > 1) return 'unread'
  return named[0]
}

/** What the backend gives one option under `ai`: a file's text (see {@link blanked}) and where the value is. */
interface AiSetting { plain: string, bare: string, at: ReadProperty }

/**
 * The option at `path` under the `ai` key of each `defineBackend` call.
 * Where it cannot be read there (the `ai` key holds a variable or a spread, or
 * no call is found), the option is looked for by its name in every file, as
 * `ai` may be written in another one.
 */
function aiSettings(rootDir: string, ...path: string[]): AiSetting[] {
  const files = backendSources(rootDir).map(blanked)
  const found = files.flatMap(({ plain, bare }) => aiKeys(plain, bare).map(ai => ({ plain, bare, at: optionAt(plain, bare, ai, path) })))
  if (found.length > 0 && found.every(({ at }) => at !== 'unread')) return found
  const byName = new RegExp(`\\b${path.at(-1)!}\\s*:\\s*`, 'g')
  return files.flatMap(({ plain, bare }) => [...bare.matchAll(byName)].map(match => ({ plain, bare, at: match.index + match[0].length })))
}

/** Whether an option is set to anything but a literal that leaves it out. A shorthand counts as set. */
function isSet({ bare, at }: AiSetting): boolean {
  return at === 'shorthand' || (typeof at === 'number' && !/^(?:false|null|undefined)\b/.test(bare.slice(at)))
}

/** The words of a condition before a bracket, `...(on && {` or `on ? {`; not `?.`. */
const CONDITION = /&&|\|\||\?(?!\.)/

/** Where the bracket that holds `at` opens in `bare`; `-1` when none does. */
function opening(bare: string, at: number): number {
  let depth = 0
  for (let index = at - 1; index >= 0; index--) {
    if (CLOSE.includes(bare[index]!)) depth++
    else if (OPEN.includes(bare[index]!) && depth-- === 0) return index
  }
  return -1
}

/**
 * Whether the option at `at` is written inside a condition, as in
 * `{ ...(on && { contentSafety }) }`: each object literal around it is read
 * for one before it, out to the call or the assignment that takes the options.
 */
function underCondition(bare: string, at: number): boolean {
  for (let open = opening(bare, at); open >= 0; open = opening(bare, open)) {
    const before = bare.slice(0, open).trimEnd()
    if (/[\w$=]$/.test(before)) return false
    const from = Math.max(before.lastIndexOf(','), opening(bare, open)) + 1
    if (CONDITION.test(before.slice(from))) return true
  }
  return false
}

/** The options of `ai.moderation` that name a provider. */
const MODERATION_ROLES = ['contentSafety', 'secondOpinion', 'knownAbuse'] as const

/** A moderation provider the backend names, and the Azure region it declares, when it does. */
export interface NamedModerationProvider {
  /** The package's adapter, or `own`: a provider the app wrote, or one doctor cannot read. */
  id: 'azure-content-safety' | 'openai-moderation' | 'arachnid-shield' | 'own'
  /** The option that names it. */
  role: typeof MODERATION_ROLES[number]
  /** The env names it needs on the deployment. */
  env: readonly string[]
  /** The `region` beside `provider: 'azure'`, as a literal. */
  region?: string
  /** The option is written inside a condition, which doctor does not read: the provider may be off. */
  conditional?: true
}

/** The package's adapter for each role: its `provider` name, and the env it reads. */
const MODERATION_ADAPTERS: Readonly<Record<NamedModerationProvider['role'], { provider: string, id: NamedModerationProvider['id'], env: readonly string[] }>> = {
  contentSafety: { provider: 'azure', id: 'azure-content-safety', env: ['CONTENT_SAFETY_ENDPOINT', 'CONTENT_SAFETY_KEY'] },
  secondOpinion: { provider: 'openai', id: 'openai-moderation', env: ['SECOND_OPINION_KEY'] },
  knownAbuse: { provider: 'arachnid-shield', id: 'arachnid-shield', env: ['KNOWN_ABUSE_KEY'] },
}

/** A quoted literal at the start of a value. */
const LITERAL = /^(['"`])([\w-]+)\1/

/** The provider whose value starts at `at`. */
function providerAt(plain: string, bare: string, at: number, role: NamedModerationProvider['role']): NamedModerationProvider {
  const literal = (name: string) => {
    const value = propertyAt(plain, bare, at, name)
    return typeof value === 'number' ? LITERAL.exec(plain.slice(value))?.[2] : undefined
  }
  const { provider, id, env } = MODERATION_ADAPTERS[role]
  if (literal('provider') !== provider) return { id: 'own', role, env: [] }
  const region = role === 'contentSafety' ? literal('region') : undefined
  return { id, role, env, ...region ? { region } : {} }
}

/** Where each entry of a provider option starts: the value itself, or the parts of a list; `-1` for one doctor cannot read. */
function entryStarts(bare: string, at: ReadProperty): number[] {
  if (typeof at !== 'number') return [-1]
  if (bare[at] !== '[') return [at]
  return topLevelParts(bare, at, closing(bare, at)).map(([from]) => from + /^\s*/.exec(bare.slice(from))![0].length)
}

/** The moderation providers the backend in `rootDir` names, every entry of a list included: what doctor checks the keys and the region of. */
export function moderationProviders(rootDir: string): NamedModerationProvider[] {
  const named = new Map<string, NamedModerationProvider>()
  for (const role of MODERATION_ROLES) {
    for (const { plain, bare, at } of aiSettings(rootDir, 'moderation', role).filter(isSet)) {
      const conditional = typeof at === 'number' && underCondition(bare, at)
      for (const start of entryStarts(bare, at)) {
        const provider = providerAt(plain, bare, start, role)
        named.set(`${role} ${provider.id}`, conditional ? { ...provider, conditional } : provider)
      }
    }
  }
  return [...named.values()]
}

/** A `ctx.storeImage(…)` call, which signs what it stores. */
const STORE_IMAGE_CALL = /\.storeImage\s*\(/

/** Whether the backend in `rootDir` writes content credentials, by `defineBackend({ ai: { provenance } })` or a `ctx.storeImage(…)` call: what `env push` generates a signing key for, and `doctor` checks. */
export function usesProvenance(rootDir: string): boolean {
  return aiSettings(rootDir, 'provenance').some(isSet) || backendSources(rootDir).some(code => STORE_IMAGE_CALL.test(blanked(code).bare))
}

/** A queue's definition, to its opening bracket. */
const QUEUE_CALL = /\bdefineQueue\s*\(/g
/** Jobs open to signed-out visitors: `guest: { perVisitor }` on the queue, `guest: true` on a kind. */
const GUEST_JOBS = /\bguest\s*(?::\s*(?:true\b|\{)|[,}])/

/** Whether a file defines a queue that takes guests. A queue given its options as a variable takes them when the file names `guest`. */
function takesGuests(bare: string): boolean {
  return [...bare.matchAll(QUEUE_CALL)].some((call) => {
    const open = call.index + call[0].length - 1
    const options = bare.slice(open, closing(bare, open))
    return GUEST_JOBS.test(options.includes('{') ? options : bare)
  })
}

/**
 * What the backend in `rootDir` declares that needs more than the backend
 * component: chats (`ai.chat`) and knowledge stores (`ai.knowledge`), which
 * need Convex's Agent and RAG components mounted, and guest jobs; and whether
 * it sets the `ai` key of `defineBackend`, and a daily `spendLimit` under it,
 * which a sandbox needs before it makes model calls. Options doctor cannot
 * read set nothing it would warn about.
 */
export function aiFeatures(rootDir: string): { chat: boolean, knowledge: boolean, guestJobs: boolean, ai: boolean, spendLimit: boolean } {
  const files = backendSources(rootDir).map(blanked)
  const keys = files.flatMap(({ plain, bare }) => aiKeys(plain, bare).map(ai => ({ ai, limit: optionAt(plain, bare, ai, ['spendLimit']) })))
  return {
    chat: files.some(({ plain }) => definesWithAi(plain, 'chat')),
    knowledge: files.some(({ plain }) => definesWithAi(plain, 'knowledge')),
    guestJobs: files.some(({ bare }) => takesGuests(bare)),
    ai: keys.some(({ ai }) => ai !== undefined && ai !== 'unread'),
    spendLimit: keys.some(({ limit }) => limit !== undefined),
  }
}

/**
 * Whether the app's `convex.config.ts` mounts a component: it imports the
 * package's `convex.config` by name and passes that name to `app.use`.
 */
export function mountsComponent(rootDir: string, pkg: '@convex-dev/agent' | '@convex-dev/rag'): boolean {
  const path = join(rootDir, resolveFunctionsDir(rootDir), 'convex.config.ts')
  if (!existsSync(path)) return false
  const code = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  const imported = COMPONENT_IMPORT[pkg].exec(code)?.[1]
  return imported !== undefined && [...code.matchAll(USE_CALL)].some(([, name]) => name === imported)
}

/** `import agent from '@convex-dev/agent/convex.config'`, and the RAG component's: the name each is imported by. */
const COMPONENT_IMPORT = {
  '@convex-dev/agent': /import\s+(\w+)\s+from\s+['"]@convex-dev\/agent\/convex\.config(?:\.js)?['"]/,
  '@convex-dev/rag': /import\s+(\w+)\s+from\s+['"]@convex-dev\/rag\/convex\.config(?:\.js)?['"]/,
} as const

/** `app.use(name`: each component the config mounts, by the name it was imported by. */
const USE_CALL = /\.use\(\s*(\w+)\b/g
