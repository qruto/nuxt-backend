import { getDocumentSize, type Value } from 'convex/values'

/**
 * The rows a read yields, up to `count`, stopping at the one that brings
 * them to `bytes`: for rows that may be large, since a transaction that
 * reads more than 16 MiB fails whole. Reads one row at least, while either
 * budget is above zero.
 *
 * @internal
 */
export async function readWithin<Row extends object>(rows: AsyncIterable<Row>, count: number, bytes: number): Promise<Row[]> {
  const kept: Row[] = []
  if (count <= 0 || bytes <= 0) return kept
  let read = 0
  for await (const row of rows) {
    kept.push(row)
    read += getDocumentSize(row as Record<string, Value>)
    if (kept.length >= count || read >= bytes) break
  }
  return kept
}
