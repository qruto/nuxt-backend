import { constantTimeEqual, hmacSha256Hex, str } from '../http.js'
import { creemTime } from './read.js'

// Creem signs a delivery with a scheme of its own
// (docs.creem.io/code/webhooks, read 2026-12-10): the `creem-signature`
// header is the hex HMAC-SHA256 of the raw body under the endpoint's
// secret, the secret's own text as the key. Nothing else is signed: no id
// and no time in a header. Both are in the body, `id` (`evt_…`) and
// `created_at` (Unix milliseconds), and are read only after the signature
// verified.
//
// An automatic retry (30 seconds, 5 minutes, 30 minutes and 6 hours after
// the first attempt) sends the same event again, `created_at` included; a
// manual resend is a new event, with a new `id` and `created_at`. With
// freshness read from `created_at`, only the first attempt and the retry
// at 30 seconds can verify: a later retry is refused, and a delivery the
// endpoint missed for longer comes back by a manual resend or a resync.

/** The fewest key bytes a secret may hold, 128 bits: a truncated paste or a placeholder is no key. */
const MIN_KEY_BYTES = 16

/** How far a delivery's `created_at` may be from now, either way. */
const TOLERANCE_MS = 300_000

/**
 * How many bytes of key a secret's text holds, at most: six bits a
 * character after the `whsec_` it is issued with. Creem's secrets are 22
 * such characters, which is sixteen bytes.
 */
const keyBytes = (secret: string): number => Math.floor(secret.replace(/^whsec_/, '').length * 3 / 4)

/** Whether `creem-signature` is the HMAC of `body` under one of `secrets`; a secret under {@link MIN_KEY_BYTES} bytes signs nothing. */
async function signedBy(body: string, headers: Headers, secrets: readonly string[]): Promise<boolean> {
  const given = headers.get('creem-signature')?.trim().toLowerCase()
  if (!given) return false
  for (const secret of secrets) {
    if (keyBytes(secret) >= MIN_KEY_BYTES && constantTimeEqual(given, await hmacSha256Hex(secret, body))) return true
  }
  return false
}

/**
 * The delivery `body` is, when its signature verifies under one of
 * `secrets`: its id and time, both from the signed body, and the body
 * itself. `null` for anything else: no signature, no key that made it,
 * a body that is not JSON or names no event id, or a `created_at` more
 * than 300 seconds from `now` either way. Nothing of the body is read
 * before the signature verified.
 */
export async function verifyCreemDelivery(body: string, headers: Headers, secrets: readonly string[], now: number): Promise<{ deliveryId: string, sentAt: number, payload: unknown } | null> {
  if (!await signedBy(body, headers, secrets)) return null
  let payload: { id?: unknown, created_at?: unknown } | null
  try {
    payload = JSON.parse(body) as typeof payload
  }
  catch {
    // Signed, and not JSON: nothing Creem sends.
    return null
  }
  const deliveryId = str(payload?.id)
  const sentAt = creemTime(payload?.created_at)
  if (!deliveryId || sentAt === null || Math.abs(now - sentAt) > TOLERANCE_MS) return null
  return { deliveryId, sentAt, payload }
}
