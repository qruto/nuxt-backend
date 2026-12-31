import { type GenericValidator, type PropertyValidators, v } from 'convex/values'
import { type JsonSchema, jsonSchema, notInJson } from './json-schema.js'
import { refuse } from './refusals.js'

// The list of what other programs may call, as the app writes it in
// `backend/v1.ts`: `'GET /strips/{id}'` and its endpoint. Here the list is
// checked when the file is evaluated, a request is matched to its entry,
// and the text of its path and query is read as what the endpoint declares.
// Runtime-neutral.

/** A method that changes something: its endpoint is a `key.mutation`. */
export type WriteMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** Every method an endpoint answers. */
export const API_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const satisfies ReadonlyArray<'GET' | WriteMethod>

/** What every endpoint declares, whatever it runs. */
export interface EndpointDefinition {
  /** What the caller must be allowed to do, a name of `permissions` in `defineBackend`: `'strips:read'`. */
  permission: string
  /** What it does, in one line: the API's description lists it. */
  summary: string
  /** More about it, for the API's description: what it leaves out, what it costs. */
  description?: string
  /** A sentence for each argument its name does not explain, for the API's description. */
  fields?: Readonly<Record<string, string>>
  /**
   * A feature the workspace's plan must include, matched as
   * `billing.requireFeature` matches it. Without it the call is refused
   * `feature_required`. Needs the `billing` key of `defineBackend`.
   */
  feature?: string
  /**
   * Offer it to people's AI assistants as a tool too: `true`, or what an
   * assistant should know before it uses one that writes. Needs the
   * `agents` key of `defineBackend`.
   */
  tool?: true | ToolHints
}

/** What an assistant can't tell from a method and a path. It asks its person first when a tool could do harm. */
export interface ToolHints {
  /** `false` when all it can do is add something. Default: any endpoint that writes may change or delete what is there. */
  destructive?: boolean
  /** `true` when it reaches people or services outside the app: it sends an email, or posts somewhere. Default `false`. */
  openWorld?: boolean
}

/** An endpoint as `key.query` and `key.mutation` return it, for `defineApi`. */
export interface Endpoint<Kind extends 'query' | 'mutation' = 'query' | 'mutation'> extends EndpointDefinition {
  kind: Kind
  args: PropertyValidators
  returns: GenericValidator
  limit?: string
  handler: (ctx: never, args: never) => unknown
}

/** The list `defineApi` takes: a method and a path, and its endpoint. `GET` takes a `key.query`, every other method a `key.mutation`. */
export type ApiEndpoints = { [Route in `GET /${string}`]: Endpoint<'query'> } & { [Route in `${WriteMethod} /${string}`]: Endpoint<'mutation'> }

/** One part of a path: text that must be there, or an argument that takes its place. */
type Segment = { text: string } | { arg: string }

/** One entry of the list, read once. */
export interface ApiRoute {
  /** As the app wrote it: `GET /strips/{id}`. */
  name: string
  method: string
  path: string
  segments: Segment[]
  endpoint: Endpoint
}

/** One endpoint, as a description of the API lists it. */
export interface ApiRouteDescription {
  name: string
  method: string
  path: string
  summary: string
  description?: string
  permission: string
  /** Whether it changes something. */
  write: boolean
  feature?: string
  tool?: true | ToolHints
  /** What it takes, path, query and body together. */
  input: JsonSchema
  /** What it answers. */
  output: JsonSchema
}

const ROUTE = /^(GET|POST|PUT|PATCH|DELETE) (\/\S+)$/
const TEXT_SEGMENT = /^[a-z0-9][a-z0-9._-]*$/
const ARG_SEGMENT = /^\{([a-z]\w*)\}$/i

/** The address the API's description is served at. */
export const OPENAPI_PATH = '/openapi.json'

const SUMMARY_MAX = 120

/** The longest name of a tool: some models take no longer one. */
const TOOL_NAME_MAX = 64

/** The kinds of argument a path or a query string can carry: text, and what text reads as. */
const TEXT_KINDS = ['string', 'id', 'float64', 'boolean', 'literal']

/** Whether an argument can be read from text. */
function readsFromText(validator: GenericValidator): boolean {
  const { kind, members } = validator as { kind: string, members?: GenericValidator[] }
  return TEXT_KINDS.includes(kind) || (kind === 'union' && members!.every(readsFromText))
}

/** Whether a query string can carry an argument: as text, or as a list of texts, its name repeated. */
function readsFromQuery(validator: GenericValidator): boolean {
  const { kind, element } = validator as { kind: string, element?: GenericValidator }
  return readsFromText(validator) || (kind === 'array' && readsFromText(element!))
}

/** What is wrong with one entry of the list, or nothing. */
function routeProblem(name: string, endpoint: Endpoint | undefined): string | undefined {
  const [, method, path] = ROUTE.exec(name) ?? []
  if (!method || !path) return 'is a method and a path, such as \'GET /strips/{id}\''
  if (path === OPENAPI_PATH) return 'is where the description of the API is served'
  const segments = path.slice(1).split('/')
  const odd = segments.find(segment => !TEXT_SEGMENT.test(segment) && !ARG_SEGMENT.test(segment))
  if (odd !== undefined) return `has the part ${JSON.stringify(odd)}: a part is lower-case letters, digits, dots and dashes, or an argument in braces`
  const kind = method === 'GET' ? 'query' : 'mutation'
  if (endpoint?.kind !== kind) return `takes a key.${kind}: GET only reads, and every other method writes`
  return endpointProblem(endpoint, segments.flatMap(segment => ARG_SEGMENT.exec(segment)?.[1] ?? []))
}

/** What is wrong with an endpoint, given the arguments its path carries. */
function endpointProblem({ kind, args, returns, summary, fields = {} }: Endpoint, inPath: string[]): string | undefined {
  if (typeof summary !== 'string' || !summary.trim() || summary.length > SUMMARY_MAX) return `needs a summary: what it does, in at most ${SUMMARY_MAX} characters`
  const wrong = inPath.find(arg => !args[arg] || args[arg].isOptional === 'optional' || !readsFromText(args[arg]))
  if (wrong) return `has {${wrong}} in its path, which must be one of its \`args\`, required, and text, a number or true and false`
  if (new Set(inPath).size < inPath.length) return 'has the same argument in its path twice'
  const stray = Object.keys(fields).find(field => !args[field])
  if (stray) return `describes ${JSON.stringify(stray)} under \`fields\`, which is none of its \`args\``
  const deep = kind === 'query' ? Object.keys(args).find(arg => !readsFromQuery(args[arg]!)) : undefined
  if (deep) return `takes \`${deep}\`, which a query string can't carry: an argument of a GET is text, a number, true or false, or a list of them`
  const foreign = [v.object(args), returns].map(notInJson).find(Boolean)
  return foreign && `takes or returns ${foreign}, which JSON can't carry`
}

/** The parts of a route's path. */
const segmentsOf = (path: string): Segment[] => path.slice(1).split('/').map((segment) => {
  const arg = ARG_SEGMENT.exec(segment)?.[1]
  return arg ? { arg } : { text: segment }
})

/** A path with its arguments' names left out: two routes with one shape answer the same requests. */
const shapeOf = ({ method, segments }: ApiRoute): string => `${method} /${segments.map(segment => 'arg' in segment ? '{}' : segment.text).join('/')}`

/**
 * Where both match, the route with text at the first part they differ in
 * comes first: `/strips/latest` before `/strips/{id}`. Routes of another
 * length never match the same request, and go by their length: a sort takes
 * an order between any two.
 */
function bySpecificity(a: ApiRoute, b: ApiRoute): number {
  if (a.segments.length !== b.segments.length) return a.segments.length - b.segments.length
  for (const [index, segment] of a.segments.entries()) {
    const own = 'arg' in segment
    if (own !== 'arg' in b.segments[index]!) return own ? 1 : -1
  }
  return 0
}

/**
 * The app's list, checked when its file is evaluated: an entry that cannot
 * work fails the push, naming it.
 */
export function readRoutes(endpoints: ApiEndpoints): ApiRoute[] {
  const shapes = new Map<string, string>()
  const routes = Object.entries(endpoints as Record<string, Endpoint>).map(([name, endpoint]) => {
    const problem = routeProblem(name, endpoint)
    if (problem) throw new TypeError(`[nuxt-backend] defineApi: ${JSON.stringify(name)} ${problem}.`)
    const [method, path] = name.split(' ') as [string, string]
    const route = { name, method, path, segments: segmentsOf(path), endpoint }
    const twin = shapes.get(shapeOf(route))
    if (twin) throw new TypeError(`[nuxt-backend] defineApi: ${JSON.stringify(name)} and ${JSON.stringify(twin)} answer the same requests.`)
    shapes.set(shapeOf(route), name)
    return route
  })
  routes.sort(bySpecificity)
  for (const [index, operation] of operationNames(routes).entries()) {
    const { name, endpoint: { tool } } = routes[index]!
    if (tool && operation.length > TOOL_NAME_MAX) throw new TypeError(`[nuxt-backend] defineApi: ${JSON.stringify(name)} makes a tool named ${operation}, and a tool's name has at most ${TOOL_NAME_MAX} characters: shorten the path, or leave \`tool\` out.`)
  }
  return routes
}

/** The words of a route as one name: `GET /strips/{id}/pages` is `getStripsByIdPages`. */
function operationName({ method, path }: Pick<ApiRoute, 'method' | 'path'>): string {
  const words = path.slice(1).split('/').flatMap(part => part.startsWith('{') ? ['by', part.slice(1, -1)] : part.split(/[._-]/))
  return method.toLowerCase() + words.filter(Boolean).map(word => word[0]!.toUpperCase() + word.slice(1)).join('')
}

/**
 * Each route's name, for the API's description and for an assistant's tools:
 * a number after the second that reads alike (`/a-b` and `/a/b`), since a
 * generator makes a function of each.
 */
export function operationNames(routes: ReadonlyArray<Pick<ApiRoute, 'method' | 'path'>>): string[] {
  const taken = new Map<string, number>()
  return routes.map((route) => {
    const name = operationName(route)
    const count = (taken.get(name) ?? 0) + 1
    taken.set(name, count)
    return count === 1 ? name : `${name}${count}`
  })
}

/** The route a request asks for, and the texts its path gives. */
export function matchRoute(routes: readonly ApiRoute[], method: string, path: string): { route: ApiRoute, params: Record<string, string> } | null {
  const parts = path.replace(/\/$/, '').slice(1).split('/')
  const route = routes.find(({ method: own, segments }) => own === method && segments.length === parts.length
    && segments.every((segment, index) => 'arg' in segment ? parts[index] !== '' : segment.text === parts[index]))
  if (!route) return null
  return { route, params: Object.fromEntries(route.segments.flatMap((segment, index) => 'arg' in segment ? [[segment.arg, decoded(parts[index]!)]] : [])) }
}

/** A part of a path, its percent signs read. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part)
  }
  catch {
    throw refuse('invalid_input', { field: 'path' }, 'The path is not readable: a percent sign starts no character.')
  }
}

/** A number as JSON writes one. */
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i

/** What a text reads as for a validator; the text itself when it reads as nothing the validator takes, which then refuses it. */
function readText(validator: GenericValidator, text: string): unknown {
  const { kind, members, value } = validator as { kind: string, members?: GenericValidator[], value?: unknown }
  if (kind === 'float64' && NUMBER.test(text)) return Number(text)
  if (kind === 'boolean' && (text === 'true' || text === 'false')) return text === 'true'
  if (kind === 'literal' && String(value) === text) return value
  if (kind === 'union') return members!.map(member => readText(member, text)).find(read => typeof read !== 'string' || read !== text) ?? text
  return text
}

/** What the texts under one name of a query string read as: a list for an argument that is one, and otherwise the one there may be. */
function readQuery(name: string, validator: GenericValidator | undefined, texts: string[]): unknown {
  const element = (validator as { kind?: string, element?: GenericValidator } | undefined)?.kind === 'array' ? (validator as unknown as { element: GenericValidator }).element : undefined
  if (element) return texts.map(text => readText(element, text))
  if (texts.length > 1) throw refuse('invalid_input', { field: name, reason: 'repeated' }, `\`${name}\` is given more than once.`)
  return validator ? readText(validator, texts[0]!) : texts[0]
}

/** The JSON object a request's body holds; none for no body. */
export function readBody(body: string | undefined): Record<string, unknown> {
  if (!body?.trim()) return {}
  let read: unknown
  try {
    read = JSON.parse(body)
  }
  catch {
    throw refuse('invalid_input', { field: 'body' }, 'The body is not JSON.')
  }
  if (typeof read !== 'object' || read === null || Array.isArray(read)) throw refuse('invalid_input', { field: 'body' }, 'The body is not a JSON object.')
  return read as Record<string, unknown>
}

/**
 * The one object an endpoint takes, from the three places a request carries
 * it: the path, the query string and the body. A name given in two of them
 * is refused, since neither place outranks the other.
 */
export function readInput({ endpoint: { args } }: ApiRoute, params: Record<string, string>, query: ReadonlyArray<readonly string[]>, body: string | undefined): Record<string, unknown> {
  const texts = new Map<string, string[]>()
  for (const [name, text] of query as ReadonlyArray<readonly [string, string]>) texts.set(name, [...texts.get(name) ?? [], text])
  const places = [
    Object.entries(params).map(([name, text]) => [name, readText(args[name]!, text)] as const),
    [...texts].map(([name, given]) => [name, readQuery(name, Object.hasOwn(args, name) ? args[name] : undefined, given)] as const),
    Object.entries(readBody(body)),
  ]
  const input = new Map<string, unknown>()
  for (const [name, value] of places.flat()) {
    if (input.has(name)) throw refuse('invalid_input', { field: name, reason: 'repeated' }, `\`${name}\` is given more than once.`)
    input.set(name, value)
  }
  return Object.fromEntries(input)
}

/** One route, for a description of the API. */
export function describeRoute({ name, method, path, endpoint }: ApiRoute): ApiRouteDescription {
  const { summary, description, permission, feature, tool, args, returns, kind, fields = {} } = endpoint
  const input = jsonSchema(v.object(args))
  for (const [field, sentence] of Object.entries(fields)) input.properties![field] = { ...input.properties![field], description: sentence }
  return {
    name,
    method,
    path,
    summary,
    ...(description ? { description } : {}),
    permission,
    write: kind === 'mutation',
    ...(feature ? { feature } : {}),
    ...(tool ? { tool } : {}),
    input,
    output: jsonSchema(returns),
  }
}
