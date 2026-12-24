import { createHmac } from 'node:crypto'
import * as fc from 'fast-check'
import { Webhook } from 'standardwebhooks'
import { describe, expect, it } from 'vitest'
import { parseSecretList, parseWebhookJson } from '../../../src/convex/core/webhook-guard'
import { signatureHeaders, timestampFresh, verifyWebhookSignature, WEBHOOK_TOLERANCE_SECONDS } from '../../../src/convex/core/webhook-signatures'
import { createStripeProvider } from '../../../src/convex/billing/providers/stripe/index'
import { verifyDodoSignature } from '../../../src/convex/billing/providers/dodo/webhook'
import { verifyCreemDelivery } from '../../../src/convex/billing/providers/creem/webhook'
import stripePurchase from '../../fixtures/billing/stripe/purchase.json'
import dodoPayments from '../../fixtures/billing/dodo/payments.json'
import creemSubscriptions from '../../fixtures/billing/creem/subscriptions.json'

// Property tests (fast-check) for every webhook verifier (S6). First the
// Standard Webhooks one (`verifyWebhookSignature`, Polar and Resend):
// signatures under the `webhook-*` headers or Svix's `svix-*`, checked
// against the rotation accept-list, and Polar's legacy key reading (the
// whole secret's UTF-8 bytes) refused. Then Stripe's, Dodo's and Creem's own,
// further down. Every secret, id and time is generated: a genuine delivery
// verifies under any accepted secret in any position, and a changed body, a
// foreign secret, a stale timestamp or a legacy signature never does.

const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

/** A signing secret as the providers issue them: `whsec_` and 24 to 32 random key bytes in base64. */
const signingSecret = fc.uint8Array({ minLength: 24, maxLength: 32 }).map(bytes => `whsec_${base64(bytes)}`)

/** A secret of Polar's older kind: any printable token, which Polar read as its UTF-8 bytes. */
const legacySecret = fc.stringMatching(/^\w{16,48}$/).filter(secret => !secret.startsWith('whsec_'))

/** A spec secret whose key is too short to be one: 0 to 15 bytes. */
const shortSecret = fc.uint8Array({ maxLength: 15 }).map(bytes => `whsec_${base64(bytes)}`)

/** A delivery body: JSON, or any text (the verifier checks the bytes alone). */
const body = fc.oneof(fc.json(), fc.string({ unit: 'grapheme', maxLength: 200 }))

/** A provider message id. */
const messageId = fc.stringMatching(/^msg_[A-Za-z0-9]{1,24}$/)

/** A send time within the five-minute tolerance of now, whole seconds (the header carries seconds). */
const freshTime = fc.integer({ min: -240, max: 240 }).map(offset => new Date((Math.floor(Date.now() / 1000) + offset) * 1000))

/** A send time well outside the tolerance, either side. */
const staleTime = fc.oneof(fc.integer({ min: 330, max: 86_400 }), fc.integer({ min: -86_400, max: -330 }))
  .map(offset => new Date((Math.floor(Date.now() / 1000) + offset) * 1000))

/** Other secrets on the accept-list around the signing one, at a generated position. */
const acceptList = (signing: string) => fc.tuple(fc.array(signingSecret, { maxLength: 3 }), fc.nat()).map(([others, at]) => {
  const list = [...others]
  list.splice(at % (others.length + 1), 0, signing)
  return list
})

/** A different body than `original`. */
const otherBody = (original: string) => body.filter(candidate => candidate !== original)

/** The header names of each family the verifier reads. */
const family = fc.constantFrom('webhook', 'svix')

const headersOf = (prefix: string, id: string, at: Date, signature: string) => ({
  [`${prefix}-id`]: id,
  [`${prefix}-timestamp`]: String(Math.floor(at.getTime() / 1000)),
  [`${prefix}-signature`]: signature,
})

/** A signature under the spec's reading of a secret. */
const signed = (secret: string, id: string, at: Date, payload: string) => new Webhook(secret).sign(id, at, payload)

/** A signature keyed with `key` directly, for a key `standardwebhooks` itself refuses (the empty one). */
const signedWithKey = (key: Uint8Array, id: string, at: Date, payload: string) =>
  `v1,${createHmac('sha256', key).update(`${id}.${Math.floor(at.getTime() / 1000)}.${payload}`).digest('base64')}`

/** A signature under Polar's legacy reading: the whole secret's UTF-8 bytes as the key. */
const signedLegacy = (secret: string, id: string, at: Date, payload: string) => new Webhook(new TextEncoder().encode(secret), { format: 'raw' }).sign(id, at, payload)

describe('the one webhook verifier', () => {
  it('a delivery signed with any accepted secret verifies, wherever that secret sits in the list, under either header family', async () => {
    await fc.assert(fc.property(signingSecret.chain(secret => fc.tuple(fc.constant(secret), acceptList(secret))), body, messageId, freshTime, family, ([secret, accepted], payload, id, at, prefix) => {
      expect(verifyWebhookSignature(accepted, payload, headersOf(prefix, id, at, signed(secret, id, at, payload)))).toBe(true)
      expect(verifyWebhookSignature(accepted, payload, new Headers(headersOf(prefix, id, at, signed(secret, id, at, payload))))).toBe(true)
    }))
  })

  it('a body changed after signing never verifies', async () => {
    await fc.assert(fc.property(signingSecret, body.chain(original => fc.tuple(fc.constant(original), otherBody(original))), messageId, freshTime, family, (secret, [original, changed], id, at, prefix) => {
      expect(verifyWebhookSignature([secret], changed, headersOf(prefix, id, at, signed(secret, id, at, original)))).toBe(false)
    }))
  })

  it('a delivery signed with a secret off the list never verifies', async () => {
    await fc.assert(fc.property(signingSecret, fc.array(signingSecret, { maxLength: 3 }), body, messageId, freshTime, family, (secret, accepted, payload, id, at, prefix) => {
      fc.pre(!accepted.includes(secret))
      expect(verifyWebhookSignature(accepted, payload, headersOf(prefix, id, at, signed(secret, id, at, payload)))).toBe(false)
    }))
  })

  it('a delivery sent more than five minutes from now never verifies, even with the right secret', async () => {
    await fc.assert(fc.property(signingSecret, body, messageId, staleTime, family, (secret, payload, id, at, prefix) => {
      expect(verifyWebhookSignature([secret], payload, headersOf(prefix, id, at, signed(secret, id, at, payload)))).toBe(false)
    }))
  })

  it('a timestamp header that is not plain digits never verifies, though the library would read a number from it and its signature matches', async () => {
    // standardwebhooks parses the header with parseInt and signs the number
    // it read, so each of these forms carries a valid signature for it.
    const decorate = fc.constantFrom((seconds: string) => `${seconds}abc`, (seconds: string) => `+${seconds}`, (seconds: string) => ` ${seconds}`, (seconds: string) => `${seconds}.0`, (seconds: string) => `${seconds}e0`)
    await fc.assert(fc.property(signingSecret, body, messageId, freshTime, family, decorate, (secret, payload, id, at, prefix, form) => {
      const headers = headersOf(prefix, id, at, signed(secret, id, at, payload))
      const forged = { ...headers, [`${prefix}-timestamp`]: form(headers[`${prefix}-timestamp`]!) }
      expect(verifyWebhookSignature([secret], payload, forged)).toBe(false)
    }))
  })

  it('the verifier holds the tolerance itself: digits only, within the window either way', () => {
    const now = 1_800_000_000_000
    const seconds = now / 1000
    expect(timestampFresh(String(seconds), now)).toBe(true)
    expect(timestampFresh(String(seconds - WEBHOOK_TOLERANCE_SECONDS), now)).toBe(true)
    expect(timestampFresh(String(seconds + WEBHOOK_TOLERANCE_SECONDS), now)).toBe(true)
    expect(timestampFresh(String(seconds - WEBHOOK_TOLERANCE_SECONDS - 1), now)).toBe(false)
    expect(timestampFresh(String(seconds + WEBHOOK_TOLERANCE_SECONDS + 1), now)).toBe(false)
    for (const header of ['', '-1', `${seconds}abc`, `0x${seconds.toString(16)}`, `${seconds}.5`, '1'.repeat(13)]) expect(timestampFresh(header, now)).toBe(false)
  })

  it('a signature moved to another message id never verifies', async () => {
    await fc.assert(fc.property(signingSecret, body, messageId, messageId, freshTime, (secret, payload, signedId, sentId, at) => {
      fc.pre(signedId !== sentId)
      expect(verifyWebhookSignature([secret], payload, headersOf('webhook', sentId, at, signed(secret, signedId, at, payload)))).toBe(false)
    }))
  })

  it('a delivery missing any signature header, or mixing the two families, never verifies', async () => {
    const header = fc.constantFrom('id', 'timestamp', 'signature')
    await fc.assert(fc.property(signingSecret, body, messageId, freshTime, header, (secret, payload, id, at, part) => {
      const headers: Record<string, string> = headersOf('webhook', id, at, signed(secret, id, at, payload))
      const dropped = Object.fromEntries(Object.entries(headers).filter(([name]) => name !== `webhook-${part}`))
      expect(verifyWebhookSignature([secret], payload, dropped)).toBe(false)
      const mixed = { ...dropped, [`svix-${part}`]: headers[`webhook-${part}`]! }
      expect(verifyWebhookSignature([secret], payload, mixed)).toBe(false)
      expect(signatureHeaders(mixed)).toBeNull()
    }))
  })

  it('a delivery signed under Polar\'s earlier key reading, the whole secret\'s bytes, never verifies', async () => {
    await fc.assert(fc.property(legacySecret, body, messageId, freshTime, (secret, payload, id, at) => {
      expect(verifyWebhookSignature([secret], payload, headersOf('webhook', id, at, signedLegacy(secret, id, at, payload)))).toBe(false)
    }))
  })

  it('a bare `whsec_` is no key: a delivery signed with the empty key, or with the prefix as its key, never verifies', async () => {
    await fc.assert(fc.property(body, messageId, freshTime, family, (payload, id, at, prefix) => {
      const forged = [signedWithKey(new Uint8Array(0), id, at, payload), signedWithKey(new TextEncoder().encode('whsec_'), id, at, payload)].join(' ')
      expect(verifyWebhookSignature(['whsec_'], payload, headersOf(prefix, id, at, forged))).toBe(false)
    }))
  })

  it('a secret with under 16 bytes of key verifies nothing, even a delivery signed with it', async () => {
    await fc.assert(fc.property(shortSecret, body, messageId, freshTime, family, (secret, payload, id, at, prefix) => {
      const key = Uint8Array.from(atob(secret.slice('whsec_'.length)), char => char.charCodeAt(0))
      expect(verifyWebhookSignature([secret], payload, headersOf(prefix, id, at, signedWithKey(key, id, at, payload)))).toBe(false)
    }))
  })

  it('no secret verifies nothing', async () => {
    await fc.assert(fc.property(signingSecret, body, messageId, freshTime, (secret, payload, id, at) => {
      expect(verifyWebhookSignature([], payload, headersOf('webhook', id, at, signed(secret, id, at, payload)))).toBe(false)
    }))
  })

  it('arbitrary headers, bodies and secrets never make it throw, and never verify', async () => {
    const anyHeaders = fc.dictionary(fc.oneof(fc.constantFrom('webhook-id', 'webhook-timestamp', 'webhook-signature', 'svix-id', 'svix-timestamp', 'svix-signature'), fc.string({ maxLength: 20 })), fc.string({ maxLength: 80 }))
    await fc.assert(fc.property(anyHeaders, fc.string(), fc.array(fc.string(), { maxLength: 4 }), (headers, payload, secrets) => {
      expect(verifyWebhookSignature(secrets, payload, headers)).toBe(false)
    }))
  })
})

describe('the edge\'s parsing of what it has not verified yet', () => {
  it('the secret list keeps every non-blank entry, trimmed, in order', async () => {
    const entry = fc.string({ minLength: 1, maxLength: 40 }).map(value => value.replace(/,/g, '')).filter(value => value.trim() !== '')
    const padding = fc.constantFrom('', ' ', '  ', '\t')
    await fc.assert(fc.property(fc.array(fc.tuple(padding, entry, padding), { maxLength: 6 }), fc.array(padding, { maxLength: 3 }), (entries, blanks) => {
      const raw = [...entries.map(([before, value, after]) => `${before}${value}${after}`), ...blanks].join(',')
      expect(parseSecretList(raw)).toEqual(entries.map(([, value]) => value.trim()))
    }))
  })

  it('a body is read without ever throwing: JSON with its string `type`, anything else as the raw text', async () => {
    await fc.assert(fc.property(fc.oneof(fc.json(), fc.string()), (raw) => {
      const parsed = parseWebhookJson(raw)
      let json: unknown
      try {
        json = JSON.parse(raw)
      }
      catch {
        expect(parsed).toEqual({ payload: raw })
        return
      }
      expect(parsed.payload).toEqual(json)
      const type = typeof json === 'object' && json !== null ? (json as { type?: unknown }).type : undefined
      expect(parsed.type).toBe(typeof type === 'string' ? type : undefined)
    }))
  })
})

// The three billing providers that sign with a scheme of their own, or
// verify Standard Webhooks with their own code (S6, S7): Stripe (`t=` and a
// hex HMAC of `t.body`, keyed with the secret's text), Dodo (Standard
// Webhooks over `id.timestamp.body`) and Creem (a hex HMAC of the body
// alone; its id and time are in the body). Each signs a delivery recorded
// on the provider's sandbox, or one built from objects recorded there, with
// a generated test secret: no secret of a provider is in a fixture.

/** The time every delivery below is received at. */
const NOW = Date.UTC(2026, 11, 15, 12)

/** The characters a provider's secret text is made of. */
const secretCharacter = fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789')

/** A secret whose text is its key (Stripe, Creem): `whsec_` and 22 to 40 characters, 16 to 30 bytes of key. */
const textSecret = fc.string({ unit: secretCharacter, minLength: 22, maxLength: 40 }).map(key => `whsec_${key}`)

/** A Creem secret: issued with 21 or 22 characters, taken from 20. */
const creemSecret = fc.string({ unit: secretCharacter, minLength: 20, maxLength: 40 }).map(key => `whsec_${key}`)

/** A Creem secret too short to be a key: under 20 characters after the prefix. */
const shortCreemSecret = fc.string({ unit: secretCharacter, maxLength: 19 }).map(key => `whsec_${key}`)

/** A text secret too short to be a key: under 22 characters after the prefix, under 16 bytes. */
const shortTextSecret = fc.string({ unit: secretCharacter, maxLength: 21 }).map(key => `whsec_${key}`)

const hexHmac = (key: string | Uint8Array, message: string) => createHmac('sha256', key).update(message).digest('hex')

/** A recorded Stripe event: its whole body, as Stripe delivers it, with the id `id`. */
const stripeBody = (id: string) => JSON.stringify({ ...(stripePurchase.events[0] as Record<string, unknown>), id })

/** A Dodo delivery built around a payment recorded on Dodo's test mode. */
const dodoBody = (at: number) => JSON.stringify({ business_id: 'bus_recorded', type: 'payment.succeeded', timestamp: new Date(at).toISOString(), data: { payload_type: 'Payment', ...(dodoPayments.read[0] as Record<string, unknown>) } })

/** A Creem delivery built around a subscription recorded on Creem's test store. */
const creemBody = (id: string, at: number) => JSON.stringify({ id, eventType: 'subscription.update', created_at: at, object: creemSubscriptions.items[0] })

/** A verified delivery, as each verifier answers it. */
type Verified = { deliveryId: string, sentAt: number } | null

interface Scheme {
  name: string
  secret: fc.Arbitrary<string>
  shortSecret: fc.Arbitrary<string>
  /** A delivery signed under `secret` with id `id` at `at`, and its id headers. */
  signed: (secret: string, id: string, at: number) => { body: string, headers: Record<string, string> }
  verify: (body: string, headers: Record<string, string>, secrets: string[]) => Promise<Verified>
  /** Whether the id is in the signed body (Stripe, Creem), or in the signed header (Dodo). */
  idInBody: boolean
  /** The signed time as the verifier answers it, from the time a delivery was signed at. */
  sentAt: (at: number) => number
}

const stripe = createStripeProvider({ apiKey: 'key-of-the-property-test', environment: 'sandbox', fetch: async () => {
  throw new Error('verification sends no request')
} })

const SCHEMES: Scheme[] = [
  {
    name: 'Stripe',
    secret: textSecret,
    shortSecret: shortTextSecret,
    signed: (secret, id, at) => {
      const body = stripeBody(id)
      const t = Math.floor(at / 1000)
      return { body, headers: { 'stripe-signature': `t=${t},v1=${hexHmac(secret, `${t}.${body}`)}` } }
    },
    verify: async (body, headers, secrets) => {
      const delivery = await stripe.verifyWebhook(body, new Headers(headers), secrets, NOW)
      return delivery && { deliveryId: delivery.deliveryId, sentAt: delivery.sentAt }
    },
    idInBody: true,
    sentAt: at => Math.floor(at / 1000) * 1000,
  },
  {
    name: 'Dodo',
    secret: signingSecret,
    shortSecret,
    signed: (secret, id, at) => {
      const body = dodoBody(at)
      return { body, headers: headersOf('webhook', id, new Date(at), signed(secret, id, new Date(at), body)) }
    },
    verify: (body, headers, secrets) => verifyDodoSignature(body, new Headers(headers), secrets, NOW),
    idInBody: false,
    sentAt: at => Math.floor(at / 1000) * 1000,
  },
  {
    name: 'Creem',
    secret: creemSecret,
    shortSecret: shortCreemSecret,
    signed: (secret, id, at) => {
      const body = creemBody(id, at)
      return { body, headers: { 'creem-signature': hexHmac(secret, body) } }
    },
    verify: async (body, headers, secrets) => {
      const delivery = await verifyCreemDelivery(body, new Headers(headers), secrets, NOW)
      return delivery && { deliveryId: delivery.deliveryId, sentAt: delivery.sentAt }
    },
    idInBody: true,
    sentAt: at => at,
  },
]

/** A delivery id as the providers write them. */
const eventId = fc.stringMatching(/^evt_[A-Za-z0-9]{8,24}$/)

/** A time within every scheme's window of {@link NOW}: four minutes either way. */
const inWindow = fc.integer({ min: -240_000, max: 240_000 }).map(offset => NOW + offset)

/** A signed time past every scheme's window: Creem's is the widest, 24 hours back and five minutes ahead. */
const pastWindow = fc.oneof(fc.integer({ min: 25 * 3_600_000, max: 30 * 86_400_000 }).map(age => NOW - age), fc.integer({ min: 330_000, max: 86_400_000 }).map(ahead => NOW + ahead))

/** Another secret list that holds `signing` at a generated position. */
const listAround = (signing: fc.Arbitrary<string>, others: fc.Arbitrary<string>) => fc.tuple(signing, fc.array(others, { maxLength: 3 }), fc.nat()).map(([secret, rest, at]) => {
  const list = [...rest]
  list.splice(at % (rest.length + 1), 0, secret)
  return { secret, list }
})

/** `body` with the character at `index` (wrapped) replaced by another. */
const tampered = (body: string, index: number) => {
  const at = index % body.length
  return `${body.slice(0, at)}${body[at] === 'x' ? 'y' : 'x'}${body.slice(at + 1)}`
}

describe.each(SCHEMES)('the $name verifier, over a delivery recorded on its sandbox', (scheme) => {
  it('a delivery signed with any accepted secret verifies, wherever the secret sits, and answers the signed id and time', async () => {
    await fc.assert(fc.property(listAround(scheme.secret, scheme.secret), eventId, inWindow, async ({ secret, list }, id, at) => {
      const { body, headers } = scheme.signed(secret, id, at)
      expect(await scheme.verify(body, headers, list)).toEqual({ deliveryId: id, sentAt: scheme.sentAt(at) })
    }), { numRuns: 60 })
  })

  it('a body changed by one character after signing never verifies', async () => {
    await fc.assert(fc.property(scheme.secret, eventId, inWindow, fc.nat(), async (secret, id, at, index) => {
      const { body, headers } = scheme.signed(secret, id, at)
      expect(await scheme.verify(tampered(body, index), headers, [secret])).toBeNull()
    }), { numRuns: 60 })
  })

  it('a delivery signed with a secret off the list never verifies', async () => {
    await fc.assert(fc.property(scheme.secret, fc.array(scheme.secret, { minLength: 1, maxLength: 3 }), eventId, inWindow, async (secret, others, id, at) => {
      fc.pre(!others.includes(secret))
      const { body, headers } = scheme.signed(secret, id, at)
      expect(await scheme.verify(body, headers, others)).toBeNull()
    }), { numRuns: 40 })
  })

  it('a secret too short to be a key verifies nothing, even a delivery signed with it', async () => {
    await fc.assert(fc.property(scheme.shortSecret, eventId, inWindow, async (secret, id, at) => {
      const key = secret.slice('whsec_'.length)
      const { body, headers } = scheme.name === 'Dodo'
        ? (() => {
            const dodo = dodoBody(at)
            const bytes = Uint8Array.from(atob(key), character => character.charCodeAt(0))
            return { body: dodo, headers: headersOf('webhook', id, new Date(at), signedWithKey(bytes, id, new Date(at), dodo)) }
          })()
        : scheme.signed(secret, id, at)
      expect(await scheme.verify(body, headers, [secret])).toBeNull()
    }), { numRuns: 40 })
  })

  it('a delivery signed outside the window never verifies: refused, or stale under its signed id (Creem)', async () => {
    await fc.assert(fc.property(scheme.secret, eventId, pastWindow, async (secret, id, at) => {
      const { body, headers } = scheme.signed(secret, id, at)
      const answer = scheme.verify(body, headers, [secret])
      if (scheme.name === 'Creem') await expect(answer).rejects.toEqual(expect.objectContaining({ name: 'StaleDelivery', deliveryId: id }))
      else expect(await answer).toBeNull()
    }), { numRuns: 40 })
  })

  // S7: the id a delivery is claimed by is one its signature covers.
  it('the delivery id is the signed one: an id header beside it changes nothing, and an id moved off its signature breaks it', async () => {
    await fc.assert(fc.property(scheme.secret, eventId, eventId, inWindow, async (secret, id, forged, at) => {
      fc.pre(forged !== id)
      const { body, headers } = scheme.signed(secret, id, at)
      if (scheme.idInBody) {
        const decoys = { ...headers, 'webhook-id': forged, 'svix-id': forged, 'idempotency-key': forged }
        expect(await scheme.verify(body, decoys, [secret])).toEqual({ deliveryId: id, sentAt: scheme.sentAt(at) })
      }
      else {
        expect(await scheme.verify(body, { ...headers, 'webhook-id': forged }, [secret])).toBeNull()
      }
    }), { numRuns: 40 })
  })

  it('arbitrary headers, bodies and secrets never make it throw, and never verify', async () => {
    const anyHeaders = fc.dictionary(fc.constantFrom('stripe-signature', 'creem-signature', 'webhook-id', 'webhook-timestamp', 'webhook-signature'), fc.string({ maxLength: 80 }))
    await fc.assert(fc.property(anyHeaders, fc.string({ maxLength: 200 }), fc.array(fc.string({ maxLength: 40 }), { maxLength: 3 }), async (headers, payload, secrets) => {
      expect(await scheme.verify(payload, headers, secrets)).toBeNull()
    }), { numRuns: 60 })
  })
})
