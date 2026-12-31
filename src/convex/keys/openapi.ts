import { BACKEND_ERRORS } from '../core/errors.js'
import type { JsonSchema } from './json-schema.js'
import type { ApiRouteDescription } from './routes.js'

// The API described in OpenAPI, from the app's own list: what a program's
// author, a client generator and a documentation page read at
// `/api/v1/openapi.json`. It says what `http.ts` does with every request
// too: the key, the errors, the limits and the `Idempotency-Key`.

/** What a description says beside the list. */
export interface OpenApiInfo {
  /** The API's name: the app's `brand.name` and "API". */
  title: string
  /** Its version, a file of the app: `v1`. */
  version: string
  /** Where it is served, without the version: the app's own origin, or empty for wherever the description was read. */
  origin: string
}

type Json = string | number | boolean | null | Json[] | { [key: string]: Json | undefined }
type JsonObject = { [key: string]: Json | undefined }

const ref = (kind: string, name: string): JsonObject => ({ $ref: `#/components/${kind}/${name}` })

/** The words of a route as one name: `GET /strips/{id}/pages` is `getStripsByIdPages`. */
function operationName({ method, path }: ApiRouteDescription): string {
  const words = path.slice(1).split('/').flatMap(part => part.startsWith('{') ? ['by', part.slice(1, -1)] : part.split(/[._-]/))
  return method.toLowerCase() + words.filter(Boolean).map(word => word[0]!.toUpperCase() + word.slice(1)).join('')
}

/** Each route's name, a number after the second that reads alike (`/a-b` and `/a/b`): a generator makes a function of each. */
function operationNames(routes: readonly ApiRouteDescription[]): string[] {
  const taken = new Map<string, number>()
  return routes.map((route) => {
    const name = operationName(route)
    const count = (taken.get(name) ?? 0) + 1
    taken.set(name, count)
    return count === 1 ? name : `${name}${count}`
  })
}

/** What an endpoint answers, by status: `null` is an empty 204, as `http.ts` sends it. */
function answers(output: JsonSchema): JsonObject {
  const rest = output.anyOf?.filter(member => member.type !== 'null')
  const nullable = output.type === 'null' || (rest !== undefined && rest.length < output.anyOf!.length)
  const schema = output.type === 'null' ? undefined : nullable && rest ? (rest.length === 1 ? rest[0] : { anyOf: rest }) : output
  return {
    ...(schema ? { 200: { description: 'What it answers.', content: { 'application/json': { schema: schema as Json } } } } : {}),
    ...(nullable ? { 204: { description: 'Done, with nothing to answer.' } } : {}),
  }
}

/** One endpoint. */
function operation(route: ApiRouteDescription, name: string): JsonObject {
  const { path, summary, description, permission, feature, write, input, output } = route
  const { properties = {}, required = [] } = input
  const inPath = new Set([...path.matchAll(/\{(\w+)\}/g)].map(([, arg]) => arg!))
  const rest = Object.keys(properties).filter(field => !inPath.has(field))
  const parameter = (field: string, place: 'path' | 'query'): JsonObject => {
    const { description: about, ...schema } = properties[field]!
    return { name: field, in: place, required: required.includes(field), ...(about ? { description: about } : {}), schema: schema as Json }
  }
  const body: JsonSchema = { type: 'object', properties: Object.fromEntries(rest.map(field => [field, properties[field]!])), required: required.filter(field => !inPath.has(field)), additionalProperties: false }
  const needs = [`The key needs the permission \`${permission}\`.`, ...(feature ? [`The workspace's plan needs the feature \`${feature}\`.`] : [])].join(' ')
  return {
    'operationId': name,
    summary,
    'description': [description, needs].filter(Boolean).join('\n\n'),
    'tags': [path.split('/')[1]!],
    'parameters': [
      ...[...inPath].map(field => parameter(field, 'path')),
      ...(write ? [ref('parameters', 'IdempotencyKey')] : rest.map(field => parameter(field, 'query'))),
    ],
    ...(write && rest.length > 0 ? { requestBody: { required: body.required!.length > 0, content: { 'application/json': { schema: body as Json } } } } : {}),
    'responses': { ...answers(output), 401: ref('responses', 'Unauthenticated'), 429: ref('responses', 'RateLimited'), default: ref('responses', 'Problem') },
    'x-permission': permission,
  }
}

/** A refusal's answer, as every endpoint gives it. */
const problemAnswer = (description: string, headers?: JsonObject): JsonObject => ({ description, ...(headers ? { headers } : {}), content: { 'application/problem+json': { schema: ref('schemas', 'Problem') } } })

/** What every endpoint shares: the key, the refusals and the `Idempotency-Key`. */
const COMPONENTS: JsonObject = {
  securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'An API key of a workspace, which its owners and admins make in the app\'s settings.' } },
  parameters: {
    IdempotencyKey: {
      name: 'Idempotency-Key',
      in: 'header',
      required: false,
      description: 'Text of your own, one for each thing you want done, such as a UUID. Sent again with the same request within 24 hours, it answers what the first one did, and does nothing twice.',
      schema: { type: 'string', minLength: 1, maxLength: 255 },
    },
  },
  responses: {
    Unauthenticated: problemAnswer('No key, or one that doesn\'t work any more.', { 'WWW-Authenticate': { schema: { type: 'string' } } }),
    RateLimited: problemAnswer('Too many requests: wait, then send it again.', { 'Retry-After': { description: 'How many seconds to wait.', schema: { type: 'integer' } } }),
    Problem: problemAnswer('Refused: `code` says why, and `detail` says it in words.'),
  },
  schemas: {
    Problem: {
      type: 'object',
      description: 'A refusal (RFC 9457). Tell refusals apart by `code`. Some carry more fields, such as the `field` a request got wrong.',
      properties: {
        title: { type: 'string' },
        status: { type: 'integer' },
        detail: { type: 'string', description: 'What went wrong, in words.' },
        code: { type: 'string', description: 'What went wrong, for your code. The app can add codes of its own.', examples: [...Object.keys(BACKEND_ERRORS), 'internal'] },
      },
      required: ['title', 'status', 'detail', 'code'],
      additionalProperties: true,
    },
  },
}

/** The OpenAPI 3.1 document of one version of an app's API. */
export function openApiDocument(routes: readonly ApiRouteDescription[], { title, version, origin }: OpenApiInfo): JsonObject {
  const names = operationNames(routes)
  const paths: Record<string, JsonObject> = {}
  // In the order of the paths, so that the same list always reads the same.
  for (const [index, route] of routes.entries()) (paths[route.path] ??= {})[route.method.toLowerCase()] = operation(route, names[index]!)
  return {
    openapi: '3.1.1',
    info: {
      title,
      version,
      description: 'Send your API key with every request, as `Authorization: Bearer <key>`. A request works in the workspace the key belongs to, and does only what the key is allowed to do.',
    },
    servers: [{ url: `${origin}/api/${version}` }],
    security: [{ apiKey: [] }],
    paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a < b ? -1 : 1)),
    components: COMPONENTS,
  }
}
