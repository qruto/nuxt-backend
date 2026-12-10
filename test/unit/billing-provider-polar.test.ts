import { Webhook } from 'standardwebhooks'
import { createPolarProvider, POLAR_WEBHOOK_EVENTS } from '../../src/convex/billing/providers/polar'
import { signingSecret } from '../helpers/secrets'
import { describeProvider } from './billing-provider-suite'
import type { ProviderFixtures } from './billing-provider-suite'

// Polar under the conformance suite. Its deliveries sign to Standard
// Webhooks, so the signer is the `standardwebhooks` package the runtime
// verifies with; the payload builders arrive with the adapter's own code.

const later = (builder: string): never => {
  throw new Error(`The Polar fixture's ${builder} is written with the adapter.`)
}

const fixtures: ProviderFixtures = {
  secret: () => signingSecret(),
  sign: (body, { secret, id, at }) => {
    const signature = new Webhook(secret).sign(id, new Date(at), body)
    return { body, headers: new Headers({ 'webhook-id': id, 'webhook-timestamp': String(Math.floor(at / 1000)), 'webhook-signature': signature }) }
  },
  vector: null,
  subscriptionEvent: () => later('subscriptionEvent'),
  orderEvent: () => later('orderEvent'),
  refundEvent: () => later('refundEvent'),
  subscriptionAnswer: () => later('subscriptionAnswer'),
  subscribed: POLAR_WEBHOOK_EVENTS,
  events: [],
  statuses: {
    incomplete: 'incomplete',
    incomplete_expired: 'ended',
    trialing: 'trialing',
    active: 'active',
    past_due: 'past_due',
    canceled: 'ended',
    unpaid: 'ended',
  },
}

describeProvider('polar', createPolarProvider, fixtures)
