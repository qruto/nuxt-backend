// The data `doctor` reads for the billing pipeline's unreadable deliveries
// (rule 18): a delivery whose event the adapter could not read whole, nor
// read back by id, was answered 2xx and logged `unreadable` with the
// objects it named, so nothing retries it. `doctor` runs the component's
// `pipeline:unreadableDeliveries` on the deployment and words what this
// returns as its finding.

/** How far back the finding looks: the delivery log keeps 30 days. */
export const UNREADABLE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000

/** How many deliveries the finding lists by name; the count covers the rest. */
const LISTED = 50

/** One row of `pipeline:unreadableDeliveries`. */
export interface UnreadableDelivery {
  deliveryId: string
  type?: string
  /** The objects its events named, as `<provider type> <object id>`, comma-separated. */
  objects: string
  receivedAt: number
}

/** What the finding says: how many, since when, the latest of them, and each object they named once. */
export interface UnreadableDeliveries {
  /** How many the log holds in the window, up to the component's own cap. */
  count: number
  since: number
  latestAt: number
  /** The latest first, at most 50. */
  deliveries: UnreadableDelivery[]
  /** The objects named, once each, in the order they were last seen: the ones to look up in the provider's dashboard. */
  objects: string[]
}

/** Calls a component query on the deployment: `convex run --component backend <path> <args>` for the CLI. */
export type RunComponentQuery = (path: 'pipeline:unreadableDeliveries', args: { since: number, limit: number }) => Promise<UnreadableDelivery[]>

/** The rows of the window, summed up for the finding; `null` when there are none, a pass. */
export function unreadableDeliveriesOf(rows: readonly UnreadableDelivery[], since: number): UnreadableDeliveries | null {
  const latest = [...rows].filter(row => row.receivedAt >= since).sort((a, b) => b.receivedAt - a.receivedAt)
  if (latest.length === 0) return null
  const objects = [...new Set(latest.flatMap(row => row.objects.split(',').map(object => object.trim()).filter(Boolean)))]
  return { count: latest.length, since, latestAt: latest[0]!.receivedAt, deliveries: latest.slice(0, LISTED), objects }
}

/** Read the window's unreadable billing deliveries from the deployment and sum them up for the finding. */
export async function readUnreadableDeliveries(run: RunComponentQuery, now = Date.now()): Promise<UnreadableDeliveries | null> {
  const since = now - UNREADABLE_WINDOW_MS
  return unreadableDeliveriesOf(await run('pipeline:unreadableDeliveries', { since, limit: 200 }), since)
}
