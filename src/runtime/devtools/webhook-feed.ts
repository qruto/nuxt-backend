import type { BackendError } from '../core/utils/backend-error'
import type { BackendDevtoolsBridgeHost, DevtoolsWebhookDeliverySnapshot } from './types'

/**
/**
 * What the delivery feed answered: its rows, `null` when it refused the
 * caller (it is for administrators, so a refusal is `forbidden` or, signed
 * out, `unauthenticated`), `undefined` while it has not answered.
 */
export function webhookFeedAnswer<Row>(data: Row[] | undefined, error: BackendError | null): Row[] | null | undefined {
  return error?.code === 'forbidden' || error?.code === 'unauthenticated' ? null : data
}

/**
 * Mirror the delivery feed's answer into the bridge: its rows, or `null`
 * for a feed that refused the caller (anyone but an admin), which reads as
 * "admins only" rather than as a log with nothing in it. The feed's state goes in before its rows: the activity
 * log compares rows only while the feed stays as it was.
 */
export function patchWebhookFeed(
  patch: BackendDevtoolsBridgeHost['patch'],
  rows: readonly DevtoolsWebhookDeliverySnapshot[] | null,
): void {
  patch('webhookFeed', rows === null ? 'admins-only' : 'readable')
  patch('webhooks', (rows ?? []).map(row => ({
    service: row.service,
    deliveryId: row.deliveryId,
    type: row.type,
    outcome: row.outcome,
    note: row.note,
    receivedAt: row.receivedAt,
    count: row.count,
    canReplay: row.canReplay,
    ...(row.replayedAt === undefined ? {} : { replayedAt: row.replayedAt }),
  })))
}
