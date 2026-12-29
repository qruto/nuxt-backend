import { runConvex } from '../../convex-cli'
import { deploymentFlags } from '../../env-push'

// The billing deliveries `doctor` reports as `billing-unreadable`: one whose
// event the adapter could not read whole, nor read back by id, was answered
// 2xx and logged `unreadable` with the objects it named, so nothing retries it.

/** How far back the finding looks: the delivery log keeps 30 days. */
export const UNREADABLE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000

/** How many deliveries are read: the component's own most. */
export const UNREADABLE_READ = 200

/** One row of the component's `pipeline:unreadableDeliveries`. */
export interface UnreadableDelivery {
  deliveryId: string
  type?: string
  /** The objects its events named, as `<provider type> <object id>`, comma-separated. */
  objects: string
  receivedAt: number
}

/** What the finding says: how many, when the last came, and what to look up. */
export interface UnreadableDeliveries {
  count: number
  latestAt: number
  /** The objects named, once each, the last seen first: the provider's own ids. */
  objects: string[]
}

/** The rows summed up, newest first as the component answers them; `latestAt` is 0 without any. */
export function unreadableDeliveriesOf(rows: readonly UnreadableDelivery[]): UnreadableDeliveries {
  const objects = new Set(rows.flatMap(row => row.objects.split(',').map(object => object.trim()).filter(Boolean)))
  return { count: rows.length, latestAt: rows[0]?.receivedAt ?? 0, objects: [...objects] }
}

/** The last 30 days' unreadable billing deliveries, or `null` when they cannot be read: no answer, or a backend from before the function. */
export async function readUnreadableDeliveries(rootDir: string, prod: boolean, now = Date.now()): Promise<UnreadableDeliveries | null> {
  try {
    const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', 'pipeline:unreadableDeliveries', JSON.stringify({ since: now - UNREADABLE_WINDOW_MS, limit: UNREADABLE_READ })])
    const rows = JSON.parse(stdout) as unknown
    return Array.isArray(rows) ? unreadableDeliveriesOf(rows as UnreadableDelivery[]) : null
  }
  catch {
    return null
  }
}
