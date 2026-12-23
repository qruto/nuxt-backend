import { providerClient } from '../../../src/convex/billing/providers/http'

// The fake provider's API as a test drives it, over the backend's HTTP
// path: a body goes out in snake_case, an answer comes back camelCase,
// metadata as it is. For the calls no function of the package makes: a
// checkout paid by hand, a subscription change, a customer's state. Global
// `fetch` reaches the fake, as each suite stubs it.

/** What one call answered: the value, or why there is none. */
export type PolarResult<T> = { ok: true, value: T, error?: undefined } | { ok: false, error: Error, value?: undefined }

/** Records whose keys are data: kept as they are both ways. */
const DATA_RECORDS = new Set(['metadata', 'custom_field_data', 'customer_metadata', 'payment_processor_metadata', 'benefit_metadata'])

const snakeKey = (key: string) => key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)
const camelKey = (key: string) => key.replace(/_([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase())

/** Rename every key of a JSON value, but a data record's own. */
function renamed(value: unknown, rename: (key: string) => string, data = false): unknown {
  if (Array.isArray(value)) return value.map(entry => renamed(entry, rename))
  if (typeof value !== 'object' || value === null || value instanceof Date) return value
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    const wire = snakeKey(key)
    return [data ? key : rename(key), data ? entry : renamed(entry, rename, DATA_RECORDS.has(wire) && !Array.isArray(entry))]
  }))
}

/** A camelCase value as Polar's API writes it. */
export const toWire = (value: unknown): unknown => renamed(value, snakeKey)

/** What Polar's API wrote, in camelCase. */
export const fromWire = (value: unknown): unknown => renamed(value, camelKey)

type Query = Record<string, string | number | boolean | ReadonlyArray<string>>

/** One request to the fake provider: `path` under `/v1/`, a list in the query as the key repeated. */
export async function polarCall<T = Record<string, unknown>>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, query: Query = {}): Promise<PolarResult<T>> {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    for (const entry of Array.isArray(value) ? value : [value]) params.append(key, String(entry))
  }
  const call = providerClient('polar', 'https://sandbox-api.polar.sh/v1/', { authorization: 'Bearer polar_oat_fake' }, (input, init) => globalThis.fetch(input, init))
  try {
    const answer = await call(`${method} ${path}`, { method, path: params.size > 0 ? `${path}?${params}` : path, ...(body === undefined ? {} : { body: toWire(body) }) })
    return { ok: true, value: fromWire(answer) as T }
  }
  catch (error) {
    return { ok: false, error: error as Error }
  }
}
