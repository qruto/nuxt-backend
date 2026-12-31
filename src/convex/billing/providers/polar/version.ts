import type { BillingProviderOptions } from '../provider.js'

// Polar dates its API, and a request that names no version gets the current
// one, which changes every quarter: 2027-01 takes over on 2027-01-11. A
// version is served for some nine months, the last three as the deprecated
// one, then a request that names it answers `404`
// (https://polar.sh/docs/api-reference/2027-01/versioning, read 2026-12-31).

/**
 * The API version the adapter is written against: every request names it,
 * and so does every webhook endpoint `billing sync` makes. Polar removes it
 * in April 2027.
 */
export const POLAR_API_VERSION = '2026-10'

const HEADER = 'polar-version'

/** A `fetch` that names the version, and which one it still names. */
export interface VersionedFetch {
  readonly fetch: typeof fetch
  /** {@link POLAR_API_VERSION}, or `undefined` once Polar turned out to have removed it. */
  readonly version: () => string | undefined
}

/**
 * `fetch`, naming {@link POLAR_API_VERSION}. Polar answers `404` for a
 * version it does not serve, which every caller reads as a thing that is not
 * there: a customer never made, an erasure already done. Polar names the
 * version it answered under (`polar-version`) on a thing's own `404`, and
 * none on a version's (sandbox, 2026-12-31). So a `404` that does not name
 * this one is asked again without a version, and that answer is the one that
 * counts: an app that outlives the version runs on Polar's current one until
 * it is updated. A `404` changed nothing at Polar, so any request can be
 * sent again.
 */
export function versionedFetch(fetchImpl: BillingProviderOptions['fetch'] = globalThis.fetch): VersionedFetch {
  let removed = false
  // The client sends its headers as a plain record (http.ts).
  const send = (input: Parameters<typeof fetch>[0], init: RequestInit | undefined, named: boolean) =>
    fetchImpl(input, { ...init, headers: { ...init?.headers as Record<string, string> | undefined, ...(named ? { [HEADER]: POLAR_API_VERSION } : {}) } })
  return {
    version: () => removed ? undefined : POLAR_API_VERSION,
    fetch: async (input, init) => {
      if (removed) return send(input, init, false)
      const answer = await send(input, init, true)
      if (answer.status !== 404 || answer.headers.get(HEADER) === POLAR_API_VERSION) return answer
      await answer.body?.cancel()
      const current = await send(input, init, false)
      removed = current.status !== 404
      return current
    },
  }
}

/** Whether an endpoint sends its payloads in a version older than `version`: `YYYY-MM`, so the text's order is the time's. */
export const olderVersion = (held: unknown, version: string | undefined): held is string => typeof held === 'string' && version !== undefined && /^\d{4}-\d{2}$/.test(held) && held < version
