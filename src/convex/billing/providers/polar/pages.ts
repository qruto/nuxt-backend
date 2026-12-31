import type { ProviderCall } from '../http.js'
import { everyPage, type Listing, listedItems } from '../listing.js'
import type { ProviderPage } from '../provider.js'
import { ProviderAnswerError } from '../types.js'

// How the Polar adapter reads an answer: a record or a failure, a list page
// by page.

export type Raw = Record<string, unknown>
export type Page = { items?: unknown, pagination?: { max_page?: number } } | undefined

/** The record a reader made of an answer, or the failure of an answer it could not read. */
export function readAs<T>(operation: string, read: T | null): T {
  if (read === null) throw new ProviderAnswerError('polar', operation)
  return read
}

/** One page of a Polar list; the cursor is the page number. */
export async function pageOf<T>(call: ProviderCall, listing: Listing<T, Record<string, string>>, cursor?: string): Promise<ProviderPage<T>> {
  const page = Number(cursor ?? 1)
  const answer = await call<Page>(listing.operation, { method: 'GET', path: listing.path, query: { ...listing.query, limit: 100, page } })
  if (!Array.isArray(answer?.items)) throw new ProviderAnswerError('polar', listing.operation)
  const items = listedItems('polar', listing, answer.items, item => (item as Raw | null)?.id)
  return { items, next: page < (answer.pagination?.max_page ?? 1) ? String(page + 1) : null }
}

/** Every page of a Polar list. */
export const everyPolarPage = <T>(call: ProviderCall, listing: Listing<T, Record<string, string>>): Promise<T[]> => everyPage('polar', listing.operation, cursor => pageOf(call, listing, cursor))
