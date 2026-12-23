import { Webhook } from 'standardwebhooks'

// The one verifier every inbound webhook runs through: `/billing/events`
// (Polar) and `/email/events` (Resend, which signs through Svix). Both sign
// to the Standard Webhooks scheme: an HMAC-SHA256 over `id.timestamp.body`,
// sent as `v1,<base64>` in a signature header beside the id and the
// timestamp. Kept apart from the routes so the property tests
// (test/unit/property/) can drive it directly.

/**
 * How far a delivery's timestamp may be from now, either way, in seconds:
 * the Standard Webhooks tolerance. An older delivery replayed fails, and so
 * does one dated ahead; a redelivery inside the window is caught by the
 * delivery log's dedupe on its id.
 */
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60

/** A delivery's signature headers, read from one family of names. */
export interface WebhookSignatureHeaders {
  'webhook-id': string
  'webhook-timestamp': string
  'webhook-signature': string
}

type HeaderSource = Headers | Readonly<Record<string, string>>

function headerOf(headers: HeaderSource, name: string): string | undefined {
  if (typeof (headers as Headers).get === 'function') return (headers as Headers).get(name) ?? undefined
  const record = headers as Readonly<Record<string, string>>
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === name) return record[key]
  }
  return undefined
}

/** Every header a signature reads: the id, the time and the signature, in both families. */
export const SIGNATURE_HEADER_NAMES: ReadonlySet<string> = new Set(['webhook', 'svix'].flatMap(prefix => ['id', 'timestamp', 'signature'].map(part => `${prefix}-${part}`)))

/**
 * A delivery's signature headers: the spec's `webhook-*` names, or Svix's
 * `svix-*` (Resend's), never a mix of both, so an id from one family can't
 * pair with a signature from the other. `null` when the family it starts
 * lacks one of the three.
 */
export function signatureHeaders(headers: HeaderSource): WebhookSignatureHeaders | null {
  for (const prefix of ['webhook', 'svix']) {
    const id = headerOf(headers, `${prefix}-id`)
    const timestamp = headerOf(headers, `${prefix}-timestamp`)
    const signature = headerOf(headers, `${prefix}-signature`)
    if (id || timestamp || signature) {
      return id && timestamp && signature ? { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signature } : null
    }
  }
  return null
}

/**
 * The id a delivery's headers claim: the spec's `webhook-id`, else Svix's
 * `svix-id`. Unverified: only the label a refused request is counted
 * under. A delivery is claimed by the id {@link verifiedWebhookId} answers.
 * `null` when there is none.
 */
export function deliveryIdOf(headers: HeaderSource): string | null {
  return headerOf(headers, 'webhook-id') || headerOf(headers, 'svix-id') || null
}

/** The Standard Webhooks secret prefix, public and so no part of a key. */
const SECRET_PREFIX = 'whsec_'

/**
 * The fewest key bytes a reading of a secret may have, 128 bits. A shorter
 * key, the empty one of a bare `whsec_` above all (a truncated paste or a
 * placeholder), is one anyone can guess and sign with, so it is no key. The
 * check is the verifier's own and does not lean on the library's version:
 * `standardwebhooks` 1.0.0 accepts an empty key. The providers issue 24 or 32.
 */
const MIN_KEY_BYTES = 16

/** A secret without its `whsec_` prefix: the key material the spec reads. */
function materialOf(secret: string): string {
  return secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret
}

/** How many bytes the base64 `encoded` decodes to (its padding dropped). */
function decodedLength(encoded: string): number {
  let end = encoded.length
  while (end > 0 && encoded[end - 1] === '=') end--
  return Math.floor(end * 3 / 4)
}

/**
 * The verifier a secret yields under the spec's reading (the `whsec_`
 * prefix dropped and the rest base64-decoded). A secret with fewer than
 * {@link MIN_KEY_BYTES} bytes of key material, or one that is not base64
 * after its prefix, yields none, and so only fails to verify.
 */
function verifierOf(secret: string): Webhook | null {
  if (decodedLength(materialOf(secret)) < MIN_KEY_BYTES) return null
  try {
    return new Webhook(secret)
  }
  catch {
    // Not base64 after its prefix: the spec's reading has no key.
    return null
  }
}

/** A delivery timestamp as the spec writes it: Unix seconds, digits only. */
const TIMESTAMP = /^\d{1,12}$/

/**
 * Whether a delivery's `webhook-timestamp` is digits only and within
 * {@link WEBHOOK_TOLERANCE_SECONDS} of `now` (milliseconds), either way.
 * The verifier's own check, ahead of the library's: `standardwebhooks`
 * reads the header with `parseInt`, which takes `1700000000abc` (or
 * `1.7e9`, or a leading `+`) for a number, and signs the number it read,
 * so a header the spec does not allow would verify. Fails closed on
 * anything but plain digits.
 *
 * @internal
 */
export function timestampFresh(timestamp: string, now = Date.now()): boolean {
  if (!TIMESTAMP.test(timestamp)) return false
  return Math.abs(now / 1000 - Number(timestamp)) <= WEBHOOK_TOLERANCE_SECONDS
}

/**
 * Whether a delivery verifies under one of the accepted secrets: the
 * rotation accept-list of a webhook secret variable (`"whsec_new,whsec_old"`,
 * first entry primary). It fails closed: no secret, a missing or mixed
 * header, a timestamp that is not digits only or is more than
 * {@link WEBHOOK_TOLERANCE_SECONDS} from now either way (checked here, not
 * only by the library: {@link timestampFresh}), or a signature that matches none of the keys is `false`, and
 * nothing in it throws. The comparison is constant-time
 * (`standardwebhooks`), and the body is the raw text as delivered: verify it
 * before parsing anything.
 *
 * @internal
 */
export function verifyWebhookSignature(secrets: readonly string[], body: string, headers: HeaderSource): boolean {
  return verifiedWebhookId(secrets, body, headers) !== null
}

/**
 * The id of a delivery that verifies under one of `secrets`
 * ({@link verifyWebhookSignature}), from the header family the signature
 * covers (the spec signs `id.timestamp.body`); `null` when it does not
 * verify. The one id a delivery is claimed by (S7).
 *
 * @internal
 */
export function verifiedWebhookId(secrets: readonly string[], body: string, headers: HeaderSource): string | null {
  const signed = signatureHeaders(headers)
  if (!signed || !timestampFresh(signed['webhook-timestamp'])) return null
  const verified = secrets.some((secret) => {
    const verifier = verifierOf(secret)
    if (!verifier) return false
    try {
      verifier.verify(body, { ...signed }, { jsonParse: false })
      return true
    }
    catch {
      // Not this key: the next one may be the other half of a rotation.
      return false
    }
  })
  return verified ? signed['webhook-id'] : null
}
