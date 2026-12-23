import { timestampFresh } from '../../../core/webhook-signatures.js'
import { constantTimeEqual, hmacSha256Hex } from '../http.js'

// Stripe signs `<t>.<body>` with HMAC-SHA256, keyed with the endpoint's
// whole signing secret (`whsec_…`, its text as it is), and sends the result
// as hex in `Stripe-Signature: t=<seconds>,v1=<hex>[,v1=<hex>]`. A rolled
// secret keeps signing beside the new one for as long as the roll says, so
// one header can carry a `v1` per secret. A test-mode
// delivery adds a fake `v0`, and the header may carry other entries the
// signature does not cover: only `t` and `v1` are read.
// https://docs.stripe.com/webhooks#verify-manually (read 2026-12-10)

/** The fewest key bytes a secret may hold, 128 bits: a truncated paste or a placeholder is no key. */
const MIN_KEY_BYTES = 16

/**
 * How many bytes of key a secret's text can hold, at most: six bits a
 * character, after the public `whsec_` prefix. Sixteen characters are
 * twelve bytes of key, not sixteen.
 */
const keyBytes = (secret: string): number => Math.floor(secret.replace(/^whsec_/, '').length * 3 / 4)

/** The signed time and the `v1` signatures of a `Stripe-Signature` header; `null` for a header with no time, or with two. */
function signatureOf(header: string | null): { timestamp: string, signatures: string[] } | null {
  const times: string[] = []
  const signatures: string[] = []
  for (const entry of (header ?? '').split(',')) {
    const at = entry.indexOf('=')
    const key = entry.slice(0, Math.max(at, 0)).trim()
    const value = entry.slice(at + 1).trim()
    if (key === 't') times.push(value)
    else if (key === 'v1' && value) signatures.push(value)
  }
  return times.length === 1 && signatures.length > 0 ? { timestamp: times[0]!, signatures } : null
}

/**
 * When a delivery was signed, in Unix milliseconds, if its signature
 * verifies under one of `secrets`; `null` for anything else: no header, a
 * time that is not digits or is more than 300 seconds from `now` either
 * way, no `v1`, a secret too short to be a key, or no secret that made one
 * of the signatures. Nothing of the body is read.
 */
export async function stripeSignedAt(body: string, headers: Headers, secrets: readonly string[], now: number): Promise<number | null> {
  const signed = signatureOf(headers.get('stripe-signature'))
  if (!signed || !timestampFresh(signed.timestamp, now)) return null
  for (const secret of secrets) {
    if (keyBytes(secret) < MIN_KEY_BYTES) continue
    const expected = await hmacSha256Hex(secret, `${signed.timestamp}.${body}`)
    if (signed.signatures.some(signature => constantTimeEqual(signature, expected))) return Number(signed.timestamp) * 1000
  }
  return null
}
