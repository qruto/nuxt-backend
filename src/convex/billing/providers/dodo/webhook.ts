import { timestampFresh } from '../../../core/webhook-signatures.js'
import { constantTimeEqual, hmacSha256Base64 } from '../http.js'

// Dodo signs to Standard Webhooks, and to nothing else: an HMAC-SHA256 over
// `<webhook-id>.<webhook-timestamp>.<body>`, sent as space-separated
// `v1,<base64>` entries, under the key that is the base64 after `whsec_`
// (docs.dodopayments.com/developer-resources/webhooks, read 2026-12-10).
// A rotated secret's old one keeps signing for 24 hours, so the accept-list
// holds both for a day.

/** The fewest bytes a key may have, 128 bits: a truncated paste or a bare prefix is no key. */
const MIN_KEY_BYTES = 16

/** The key a secret holds: its base64, the public `whsec_` prefix aside. `null` for text that is not base64, or decodes to too few bytes. */
function signingKey(secret: string): Uint8Array | null {
  const material = secret.startsWith('whsec_') ? secret.slice(6) : secret
  let decoded: string
  try {
    decoded = atob(material)
  }
  catch {
    return null
  }
  return decoded.length >= MIN_KEY_BYTES ? Uint8Array.from(decoded, character => character.charCodeAt(0)) : null
}

/** The `v1` signatures of a `webhook-signature` header; another version's entry is not one. */
const signaturesOf = (header: string | null): string[] => (header ?? '').split(' ').flatMap(entry => entry.startsWith('v1,') ? [entry.slice(3)] : [])

/**
 * A delivery's id and when it was sent, both from the headers its
 * signature covers, when one of `secrets` signed it; `null` otherwise: a
 * header missing, a time that is not plain digits or lies more than 300
 * seconds from `now`, no `v1` signature, a secret with no usable key, or
 * none that matches. The body is only ever hashed here.
 */
export async function verifyDodoSignature(body: string, headers: Headers, secrets: readonly string[], now: number): Promise<{ deliveryId: string, sentAt: number } | null> {
  const deliveryId = headers.get('webhook-id')
  const timestamp = headers.get('webhook-timestamp')
  const signatures = signaturesOf(headers.get('webhook-signature'))
  if (!deliveryId || !timestamp || signatures.length === 0 || !timestampFresh(timestamp, now)) return null
  for (const secret of secrets) {
    const key = signingKey(secret)
    if (!key) continue
    const expected = await hmacSha256Base64(key, `${deliveryId}.${timestamp}.${body}`)
    if (signatures.some(signature => constantTimeEqual(signature, expected))) return { deliveryId, sentAt: Number(timestamp) * 1000 }
  }
  return null
}
