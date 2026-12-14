import { timestampFresh } from '../../../core/webhook-signatures.js'
import { constantTimeEqual, hmacSha256Base64 } from '../http.js'

// Polar signs to Standard Webhooks: an HMAC-SHA256 over
// `<webhook-id>.<webhook-timestamp>.<body>`, sent as `v1,<base64>`, keyed by
// the base64 after `whsec_`, decoded. Every secret Polar issues from
// 2026-09-08 on is read so (its endpoint says
// `uses_standard_webhook_signature: true`). An older secret signed with its
// own text: it is not read here, and verifies nothing until it is rotated
// (`nuxt-backend env rotate BILLING_WEBHOOK_SECRET --prod`).

/** The fewest key bytes a secret may hold, 128 bits: a truncated paste or a placeholder is no key. */
const MIN_KEY_BYTES = 16

const STANDARD_PREFIX = 'whsec_'

function base64Bytes(text: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(text), character => character.charCodeAt(0))
  }
  catch {
    return null
  }
}

/**
 * The key `secret` signs with: the base64 after `whsec_` (or the whole
 * secret, without the prefix), decoded. `null` for a secret that is no
 * base64, or holds under {@link MIN_KEY_BYTES} bytes.
 */
export function polarWebhookKey(secret: string): Uint8Array | null {
  const decoded = base64Bytes(secret.startsWith(STANDARD_PREFIX) ? secret.slice(STANDARD_PREFIX.length) : secret)
  return decoded && decoded.length >= MIN_KEY_BYTES ? decoded : null
}

/**
 * The id and the time of a delivery whose signature verifies under one of
 * `secrets`, both from the signed headers; `null` for anything else: a
 * missing header, a time that is not digits or is more than 300 seconds
 * from `now` either way, no `v1` signature, or no key that made one.
 */
export async function verifyPolarSignature(body: string, headers: Headers, secrets: readonly string[], now: number): Promise<{ deliveryId: string, sentAt: number } | null> {
  const id = headers.get('webhook-id')
  const timestamp = headers.get('webhook-timestamp')
  const given = (headers.get('webhook-signature') ?? '').split(' ').flatMap(entry => entry.startsWith('v1,') ? [entry.slice(3)] : [])
  if (!id || !timestamp || given.length === 0 || !timestampFresh(timestamp, now)) return null
  const message = `${id}.${timestamp}.${body}`
  for (const key of secrets.flatMap(secret => polarWebhookKey(secret) ?? [])) {
    const expected = await hmacSha256Base64(key, message)
    if (given.some(signature => constantTimeEqual(signature, expected))) return { deliveryId: id, sentAt: Number(timestamp) * 1000 }
  }
  return null
}
