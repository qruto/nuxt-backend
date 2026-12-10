import { timestampFresh } from '../../../core/webhook-signatures.js'
import { constantTimeEqual, hmacSha256Base64 } from '../http.js'

// Polar signs to Standard Webhooks: an HMAC-SHA256 over
// `<webhook-id>.<webhook-timestamp>.<body>`, sent as `v1,<base64>`. What it
// signs with depends on when the endpoint's secret was issued:
//
// - a secret issued from 2026-09-08 on is a Standard Webhooks one: the key
//   is the base64 after `whsec_`, decoded (the endpoint says
//   `uses_standard_webhook_signature: true`);
// - an older secret signs with its own text: the key is the whole secret's
//   UTF-8 bytes, prefix included, which is what Polar's SDK does with every
//   secret.
//
// A secret is tried under both readings, so an endpoint keeps verifying
// through the change and a rotation's accept-list can hold one of each.

/** The fewest key bytes a reading may have, 128 bits: a truncated paste or a placeholder is no key. */
const MIN_KEY_BYTES = 16

const STANDARD_PREFIX = 'whsec_'
const encoder = new TextEncoder()

function base64Bytes(text: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(text), character => character.charCodeAt(0))
  }
  catch {
    return null
  }
}

/** A secret's text after the public prefix it was issued with. */
const materialOf = (secret: string): string => secret.replace(/^(?:whsec_|polar_whs_)/, '')

/**
 * How many bytes of key a secret's text can hold, at most: six bits a
 * character, what base64 carries, padding aside. Sixteen characters of
 * text are twelve bytes of key, not sixteen.
 */
const textKeyBytes = (text: string): number => Math.floor(text.replace(/=+$/, '').length * 3 / 4)

/**
 * The keys `secret` may have signed with: the Standard Webhooks reading
 * (the base64 after `whsec_`) and the secret's own UTF-8 bytes. A reading
 * whose key material is under {@link MIN_KEY_BYTES} bytes yields no key:
 * the decoded bytes for the first, and for the second the bytes its text
 * after the prefix can hold, never its count of characters.
 */
export function polarWebhookKeys(secret: string): Uint8Array[] {
  const keys: Uint8Array[] = []
  const decoded = base64Bytes(secret.startsWith(STANDARD_PREFIX) ? secret.slice(STANDARD_PREFIX.length) : secret)
  if (decoded && decoded.length >= MIN_KEY_BYTES) keys.push(decoded)
  if (textKeyBytes(materialOf(secret)) >= MIN_KEY_BYTES) keys.push(encoder.encode(secret))
  return keys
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
  for (const key of secrets.flatMap(polarWebhookKeys)) {
    const expected = await hmacSha256Base64(key, message)
    if (given.some(signature => constantTimeEqual(signature, expected))) return { deliveryId: id, sentAt: Number(timestamp) * 1000 }
  }
  return null
}
