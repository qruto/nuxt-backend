import type { FunctionReference, GenericActionCtx, GenericDataModel, PaginationResult } from 'convex/server'

// The reading half of an account's export: every list the component keeps
// of the person, page by page until it ends, into one document that still
// fits in the call that stores it. A list that doesn't fit whole keeps its
// newest entries, and the document's `cut` says how many it left out.

/** The document's budget: a call into the component carries at most 16 MiB, and the parts written once need room too. */
const DOCUMENT_BYTES = 10 * 1024 * 1024

/** How many rows one page asks for; the component stops it sooner once it read its bytes. */
const PAGE_ROWS = 200

/** The most pages of one list that are read, those that only count what is left out included. */
const PAGES_MAX = 500

/** The document as its file holds it: indented to read, unless that would no longer fit in the call that stores it. */
export function writeExport(document: Record<string, unknown>): string {
  const text = JSON.stringify(document, null, 2)
  return new TextEncoder().encode(text).length <= 1.4 * DOCUMENT_BYTES ? text : JSON.stringify(document)
}

/** A list the document doesn't carry whole. */
export interface ExportCut {
  /** The list, as the document names it: `activity`, or `chats.<thread id>` for one chat's messages. */
  list: string
  /** How many entries the document carries. */
  kept: number
  /** How many it leaves out. */
  leftOut: number
  /** The list was too long to count to its end: at least `leftOut` are missing. */
  atLeast?: true
}

/** One page of a list, from the cursor the last one ended at. */
type PageOf<Row> = (options: { cursor: string | null, numItems: number }) => Promise<Pick<PaginationResult<Row>, 'page' | 'isDone' | 'continueCursor'>>

/** Reads lists into one document: what is left of its budget, and what was cut. */
export interface ExportReader {
  cut: ExportCut[]
  /** Read a list to its end. One past the budget keeps what fit and counts the rest. */
  all: <Row>(list: string, pageOf: PageOf<Row>) => Promise<Row[]>
}

/** A reader with a whole document's budget. */
export function exportReader(budget: number = DOCUMENT_BYTES): ExportReader {
  const cut: ExportCut[] = []
  const encoder = new TextEncoder()
  let left = budget
  /** Takes a row's size off the budget; `false` once it no longer fits. */
  const fits = (row: unknown): boolean => {
    const size = encoder.encode(JSON.stringify(row, null, 2)).length
    if (size > left) return false
    left -= size
    return true
  }
  return {
    cut,
    all: async <Row>(list: string, pageOf: PageOf<Row>) => {
      const kept: Row[] = []
      let leftOut = 0
      let cursor: string | null = null
      let ended = false
      for (let pages = 0; !ended && pages < PAGES_MAX; pages++) {
        const { page, isDone, continueCursor } = await pageOf({ cursor, numItems: PAGE_ROWS })
        for (const row of page) {
          // Once one entry didn't fit, the older ones stay out too: the file never has a gap in the middle.
          if (leftOut === 0 && fits(row)) kept.push(row)
          else leftOut++
        }
        ended = isDone
        cursor = continueCursor
      }
      if (leftOut > 0 || !ended) cut.push({ list, kept: kept.length, leftOut, ...(ended ? {} : { atLeast: true as const }) })
      return kept
    },
  }
}

/** The component's functions an export reads. */
export interface AccountExportRefs {
  account: { exportData: FunctionReference<'query', 'internal', { userId: string }, { email: string, former: Array<{ email: string, until: number }>, ownedAlone: string[], lists: string[], data: Record<string, unknown> } | null> }
  exports: { exportPage: FunctionReference<'query', 'internal', { person: { userId: string, email: string, former?: Array<{ email: string, until: number }>, ownedAlone: string[] }, list: string, cursor: string | null, numItems: number }, { page: unknown[], isDone: boolean, continueCursor: string }> }
}

/**
 * Everything the component keeps of an account, as its export carries it,
 * and the workspaces it is the only member of; `null` for an account that
 * is gone.
 */
export async function readAccountData(ctx: Pick<GenericActionCtx<GenericDataModel>, 'runQuery'>, refs: AccountExportRefs, userId: string, reader: ExportReader): Promise<{ data: Record<string, unknown>, ownedAlone: string[] } | null> {
  const once = await ctx.runQuery(refs.account.exportData, { userId })
  if (!once) return null
  const person = { userId, email: once.email, former: once.former, ownedAlone: once.ownedAlone }
  const data: Record<string, unknown> = { ...once.data, ownedAlone: once.ownedAlone }
  for (const list of once.lists) data[list] = await reader.all(list, options => ctx.runQuery(refs.exports.exportPage, { person, list, ...options }))
  return { data, ownedAlone: once.ownedAlone }
}
