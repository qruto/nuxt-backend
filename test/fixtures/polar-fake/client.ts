import { polarClient, polarRequest, type PolarResult } from '../../../src/cli/billing/polar-api'

// The fake provider's API through the package's own fetch client
// (src/cli/billing/polar-api.ts, on the backend's HTTP path): a body goes
// out in snake_case, an answer comes back camelCase, metadata as it is.
// For the calls a test drives that no CLI function names: a checkout, a
// subscription change, a customer's state. Global `fetch` reaches the
// fake, as each suite stubs it.

/** A client for the fake provider's sandbox. */
export const fakePolar = () => polarClient({ accessToken: 'polar_oat_fake', environment: 'sandbox' })

type Query = Record<string, string | number | boolean | ReadonlyArray<string>>

/** One request to the fake provider: `path` under `/v1/`, a list in the query as the key repeated. */
export function polarCall<T = Record<string, unknown>>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, query: Query = {}): Promise<PolarResult<T>> {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    for (const entry of Array.isArray(value) ? value : [value]) params.append(key, String(entry))
  }
  const search = params.size > 0 ? `?${params}` : ''
  return polarRequest<T>(fakePolar(), `${method} ${path}`, { method, path: `${path}${search}`, ...(body === undefined ? {} : { body }) })
}
