import { describe, expect, it } from 'vitest'
import { BILLING_CAPABILITIES } from '../../src/convex/billing/providers/capabilities'
import type { BillingProvider, BillingProviderOptions } from '../../src/convex/billing/providers/provider'
import type { Order, Refund, Subscription } from '../../src/convex/billing/providers/records'
import type { BillingProviderName } from '../../src/convex/billing/providers/types'

// The conformance suite every billing adapter passes: one list of cases,
// run once per provider (billing-provider-<name>.test.ts) against the
// adapter built over a recording `fetch` and that provider's fixtures. A
// case that a provider's API cannot meet is not skipped: it asserts the
// refusal (`ProviderUnsupportedError`, and the capability that says so).
//
// Fixtures are the provider's own payloads: recorded from its sandbox and
// scrubbed (test/fixtures/billing/<name>/*.json), then varied by the
// builders below. They are signed here, by a signer of a dozen lines per
// scheme, each checked once against a vector the provider's SDK signed
// (`vector`): no provider SDK is installed.

/** One request the adapter sent, as the recording `fetch` kept it. */
export interface SentRequest {
  url: URL
  method: string
  headers: Record<string, string>
  body: string | undefined
}

/** A delivery as the provider would send it: the raw body and its headers. */
export interface SignedDelivery {
  body: string
  headers: Headers
}

/** What signing takes: the secret, the delivery's id and when it was sent. */
export interface SigningOptions {
  secret: string
  id: string
  at: number
}

/** One provider event and what the adapter must read it as. */
export interface EventCase {
  /** The provider's event name, which names the case. */
  name: string
  /** The event's body as the provider sends it; `id` and `at` are the delivery's. */
  body: (delivery: { id: string, at: number }) => string
  /** The neutral events it reads as, compared with `toMatchObject`. */
  expect: Array<Record<string, unknown>>
}

/** What a provider brings to the suite. */
export interface ProviderFixtures {
  /** A signing secret in the provider's format, made up per run (test/helpers/secrets.ts): never a literal. */
  secret: () => string
  /** Sign a body as the provider does. */
  sign: (body: string, options: SigningOptions) => Promise<SignedDelivery> | SignedDelivery
  /** A body, its secret's key bytes in hex, its headers and the time it was signed at, as the provider's own SDK signed it once: holds `sign` to the real scheme. */
  vector: { body: string, keyHex: string, headers: Record<string, string>, at: number } | null
  /** The provider's webhook body for a subscription in this state. */
  subscriptionEvent: (state: Subscription, delivery: { id: string, at: number }) => string
  /** The provider's webhook body for a paid order. */
  orderEvent: (order: Order, delivery: { id: string, at: number }) => string
  /** The provider's webhook body for a refund or a dispute in this state. */
  refundEvent: (refund: Refund, delivery: { id: string, at: number }) => string
  /** The API's answer for a subscription read, for the recording `fetch`. */
  subscriptionAnswer: (state: Subscription) => unknown
  /** The provider's names of the events the adapter's endpoint subscribes to. */
  subscribed: readonly string[]
  /** Each subscribed event with what it reads as; one with no case here fails "reads every subscribed event". */
  events: EventCase[]
  /** Every status the provider's subscription can have, with the package's word for it. */
  statuses: Record<string, Subscription['status']>
}

/** Builds the adapter under test over the suite's `fetch`. */
export type MakeAdapter = (options: BillingProviderOptions) => BillingProvider

/** The cases every adapter answers, by area. A case whose adapter is not written yet is listed, not run. */
const CASES = {
  'verifying a delivery (S6, S7)': [
    'verifies a delivery it signed and answers its id, when it was sent, how to order it and its events',
    'signs as the provider\'s SDK does (the recorded vector verifies)',
    'answers null for a body changed by one byte',
    'answers null under a secret it was not signed with',
    'answers null without the signature header',
    'answers null for a time more than 300 seconds old, or as far ahead',
    'answers null under a secret shorter than 16 bytes, even one that verifies',
    'reads nothing of an unverified body: one that is not JSON answers null, never throws',
    'takes the delivery id from signed material only: an id header the signature does not cover changes nothing',
    'accepts the second secret of a rotation and refuses one taken off the list',
    'sends no request while verifying',
    'reads an event it does not know as ignored, with the provider\'s name for it',
  ],
  'reading events': [
    'reads every subscribed event (fixtures.events)',
    'maps every status of the provider (fixtures.statuses)',
    'keeps a subscription set to end at the period\'s end active, with cancelAtPeriodEnd',
    'reports the current period\'s start on every subscription',
    'reads the entity a delivery claims from the customer\'s external id or the entity_id metadata key, and no other key',
    'orders by the provider\'s own time (Polar modified_at, Creem updated_at, Dodo the envelope\'s timestamp), or asks for a refetch of every object named (Stripe)',
    'reads a refund pending, succeeded and failed, and a dispute opened, lost and won',
    'reads customer.deleted where the provider sends it (Polar, Stripe)',
    'Dodo: a zero-amount payment for a new payment method is ignored (Dec 8)',
    'Dodo: a trial is told from an uncharged first period and the trial\'s own end, never from next_billing_date alone (Dec 8, #292)',
    'Creem: subscription.paid carries the whole subscription with its order (Dec 8)',
    'Creem: checkout.completed for a subscription is ignored; the order is subscription.paid\'s',
    'Stripe: customer.subscription.deleted reads as ended whatever the object\'s status says',
    'Stripe: a delivery that names a subscription schedule asks for the subscription\'s refetch (#282)',
  ],
  'the interleavings, through the adapter and pipeline/apply.ts': [
    'two deliveries of one failed renewal record it once (Dec 8: Dodo)',
    'an older paid event after a newer update changes nothing (open)',
    'a stale snapshot never brings a failed renewal back to active (open)',
    'two deliveries at once write one activity entry (open)',
    'a subscription never recorded is stored from its first paid event (Dec 8: Creem)',
    'a refund before its order waits, and counts when the order lands',
    'a refund that fails after it succeeded gives the credits back once (open)',
    'a plan change grants the new plan\'s credits in full and lapses the old plan\'s (open: Stripe prorated upgrade, on all four)',
    'a yearly plan\'s grant is keyed by (subscriptionId, periodStart), and its expiry follows a plan change (open)',
    'an ended subscription stays ended, and one deleted before it was seen never starts',
    'a newer repeat between two changes keeps the older change out',
    'a resend under a new delivery id makes no second effect (Creem)',
    'a delivery that claims an entity its customer is not linked to is refused (S15)',
  ],
  'calling the provider': [
    'createCheckout sends the product, the entity and the success URL, and the idempotency key where the provider takes one (Stripe, Dodo)',
    'Creem: a success URL with a port is left out of the request (Dec 8)',
    'a permanent refusal is not retryable; a timeout, 408, 429 and 5xx are',
    'an error keeps the status and the provider\'s code, never the body (S9)',
    'customers.create runs under the entity\'s own key (Stripe, Dodo), and a second one for the same entity answers the first (Polar)',
    'customers.delete anonymizes (Polar) or deletes (Stripe); Dodo and Creem refuse it, as capabilities.erasure says',
    'verifyRedirect accepts the provider\'s signature and refuses a changed query (Creem); the others refuse the call (Dec 8)',
    'refundOrder refunds in full, and in part where capabilities.refunds is partial; Creem sends the transaction and refuses a part (Dec 8)',
    'getInvoice answers a link, the bytes (Dodo) or pending, and refuses where capabilities.invoices is none (Dec 8: Creem)',
    'pauseSubscription takes a date only where capabilities.pause is until-date, and refuses where it is none',
    'changePlan answers the subscription after the change',
    'Stripe: a schedule is released only after the update succeeded (#282)',
    'uncancelSubscription takes a scheduled cancellation back (Dodo: cancel_at_next_billing_date false)',
    'getSubscription reads the pending change with the subscription (Stripe: its schedule)',
    'listSubscriptions and listOrders page to the end',
    'usage.ingest sends each record once, by its id, where capabilities.meters',
    'catalog.list reads what catalog.upsert wrote, where capabilities.catalog',
    'webhooks.ensure subscribes the endpoint to the adapter\'s own event list',
  ],
} as const

/** Run the conformance suite for one provider. */
export function describeProvider(name: BillingProviderName, makeAdapter: MakeAdapter, fixtures: ProviderFixtures): void {
  describe(`the ${name} adapter`, () => {
    const sent: SentRequest[] = []
    const recording = (async (input: URL | RequestInfo, init?: RequestInit) => {
      sent.push({ url: new URL(String(input)), method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? init.body : undefined })
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    const adapter = makeAdapter({ apiKey: 'key-of-the-suite', environment: 'sandbox', fetch: recording })

    it('names itself and carries its column of BILLING_CAPABILITIES', () => {
      expect(adapter.name).toBe(name)
      expect(adapter.environment).toBe('sandbox')
      expect(adapter.capabilities).toBe(BILLING_CAPABILITIES[name])
      expect(adapter.capabilities.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    })

    it('has the optional members its capabilities promise, and no others', () => {
      expect(adapter.usage !== undefined).toBe(adapter.capabilities.meters)
      if (!adapter.capabilities.catalog) expect(adapter.discounts).toBeUndefined()
      expect(sent).toEqual([])
    })

    it('brings a secret of its own and the package\'s word for each of the provider\'s statuses', () => {
      expect(fixtures.secret()).not.toBe(fixtures.secret())
      for (const status of Object.values(fixtures.statuses)) expect(['incomplete', 'trialing', 'active', 'past_due', 'paused', 'ended']).toContain(status)
      expect(Object.values(fixtures.statuses)).toContain('ended')
    })

    it('subscribes to each event once, and has no case for one it does not subscribe to', () => {
      expect(new Set(fixtures.subscribed).size).toBe(fixtures.subscribed.length)
      expect(fixtures.subscribed.length).toBeGreaterThan(0)
      for (const event of fixtures.events) expect(fixtures.subscribed).toContain(event.name)
    })

    for (const [area, cases] of Object.entries(CASES)) {
      describe(area, () => {
        for (const title of cases) it.todo(title)
      })
    }
  })
}
