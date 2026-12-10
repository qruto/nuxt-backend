import { loggableId } from './http.js'
import type { ProviderPage } from './provider.js'
import { type BillingProviderName, ProviderAnswerError } from './types.js'

/** How a provider's list is read: each item by `read`, after `keep` left out the ones the package does not keep. */
export interface Listing<T, Query = Record<string, unknown>> {
  operation: string
  path: string
  query?: Query
  read: (item: unknown) => T | null
  keep?: (item: unknown) => boolean
}

/**
 * The items of one page a listing keeps, each read. An item the reader
 * cannot read (a status the package has no word for, a field missing) fails
 * the whole listing, naming the object: a resync must never take "could not
 * read" for "is not there".
 */
export function listedItems<T>(provider: BillingProviderName, { operation, read, keep = () => true }: Pick<Listing<T>, 'operation' | 'read' | 'keep'>, items: unknown[], idOf: (item: unknown) => unknown): T[] {
  return items.filter(keep).map((item) => {
    const record = read(item)
    if (record === null) throw new ProviderAnswerError(provider, operation, 200, loggableId(idOf(item)))
    return record
  })
}

/**
 * Every page of a list, one after the other, from the first. A next cursor
 * the list already answered (a page that names itself, or one before it)
 * fails the listing as an answer the adapter cannot read: it would loop.
 */
export async function everyPage<T>(provider: BillingProviderName, operation: string, pageOf: (cursor?: string) => Promise<ProviderPage<T>>): Promise<T[]> {
  const all: T[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await pageOf(cursor)
    all.push(...page.items)
    cursor = page.next ?? undefined
    if (cursor !== undefined && seen.has(cursor)) throw new ProviderAnswerError(provider, operation)
    if (cursor !== undefined) seen.add(cursor)
  } while (cursor)
  return all
}
