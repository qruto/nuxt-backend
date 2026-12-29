import type { FindingEntries } from './types'

/** Billing access and events, and the catalog against the provider's settings. */
export const BILLING_FINDINGS = {
  'billing-access': { title: 'Billing access', prod: 'fail', fixable: true },
  // `billing sync` sets the secret, and `doctor --fix` never runs it.
  'billing-webhook-secret': { title: 'Billing webhooks', prod: 'fail' },
  'deployment-billing-access-token': { title: 'Deployment BILLING_ACCESS_TOKEN', prod: 'fail', fixable: true },
  'deployment-billing-webhook-secret': { title: 'Deployment BILLING_WEBHOOK_SECRET', prod: 'fail' },
  'billing-webhook-route': { title: 'Billing webhook route', prod: 'fail' },
  // The provider's endpoint for the deployment: still delivering, and subscribed to every event the package handles.
  'billing-webhook-enabled': { title: 'Billing webhook endpoint', prod: 'fail', fixable: true },
  'billing-webhook-events': { title: 'Billing webhook events', fixable: true },
  'billing-meter-usage': { title: 'Billing meters' },
  // The credit ledger's spends the provider's meter has not taken an hour on, and on Polar the meter's ingested usage against what the ledger sent it.
  'billing-meter-mirror': { title: 'Meter mirror' },
  // What a billing delivery owed the rest of the app that ran out of tries: the component's outbox keeps it until `doctor --fix` runs it again.
  'billing-effects': { title: 'Billing effects', fixable: true },
  // A billing delivery whose event the adapter could not read: answered 2xx, so the provider never sends it again.
  'billing-unreadable': { title: 'Unreadable billing deliveries' },
  // A sweep the component still wakes after backend.ts dropped its domain; the row goes by hand.
  'billing-sweep-handle': { title: 'Sweep handles' },
  'billing-organization': { title: 'Billing organization' },
  // The customers the deployment maps entities onto, asked of the token's organization; `billing reset` clears them, never `doctor --fix`.
  'billing-customer-mapping': { title: 'Customer mappings', prod: 'fail' },
  'billing-multiple-subscriptions': { title: 'Multiple subscriptions' },
  'billing-proration': { title: 'Plan change proration' },
  'billing-feature-grace': { title: 'Feature grace period' },
  // `doctor --fix` turns these on at the provider, after you confirm; never off.
  'billing-trial-abuse': { title: 'Trial abuse prevention', fixable: true },
  'billing-portal': { title: 'Customer portal' },
  // Stripe, Dodo, Creem: no API says whether they email about a failed payment, so --prod reminds of it.
  'billing-customer-emails': { title: 'Customer emails', fixable: true },
  // The provider's own checkout links that sell a catalog product: deleted in its dashboard, never by `doctor --fix`.
  'billing-checkout-links': { title: 'Provider checkout links' },
  // The catalog's prices against the organization's default currency, which the provider wants on every product.
  'billing-currency': { title: 'Billing currency' },
  // A plan product the sync found carries the features the catalog gives its plan; `billing sync` attaches what is missing.
  'billing-plan-features': { title: 'Plan features' },
  // A plan or pack product's live prices against the catalog's: the sync never rewrites a product it made.
  'billing-catalog-drift': { title: 'Catalog drift' },
  // A product still carrying a credit benefit the package attached before the credit ledger granted credits; `billing sync` detaches it.
  'billing-credit-features': { title: 'Credits at the provider' },
  // Billing set up with no billing.catalog.ts: the deployment runs, and sells nothing.
  'billing-catalog-missing': { title: 'Billing catalog' },
  // A plan offered as a gift has its private one-time gift product per length; `billing sync` makes them.
  'billing-gift-products': { title: 'Plan gift products' },
  'billing-feature-flags': { title: 'Feature flags' },
  'billing-promotion-limits': { title: 'Promotion limits' },
  'billing-promotion-portal': { title: 'Promotions and plan changes' },
  // Each paid plan price and pack has its id in billing.generated.ts, under the provider sold with and shaped as its own (on Polar, only the shape: Polar's organization checks say the rest).
  'billing-adapter-ids': { title: 'Provider product ids', prod: 'fail' },
  // Stripe, Creem: BILLING_ACCESS_TOKEN is a key of the environment billed (test or live); under --prod the shell's, since production's own is not read.
  'billing-adapter-token': { title: 'Provider key', prod: 'fail' },
  // Stripe: a promotion of the catalog not synced yet. Dodo, Creem: they take none.
  'billing-adapter-promotions': { title: 'Promotions on the provider' },
  // Stripe, Dodo, Creem: a plan's usage prices are Polar's, billed nowhere there.
  'billing-adapter-usage': { title: 'Usage billing on the provider' },
  // --prod only: the catalog against the production ids billing sync wrote.
  'billing-catalog-production': { title: 'Production catalog' },
  // --prod only: whether billing sells on production yet (a token and a production catalog); before it does, the findings that only say so warn.
  'billing-launch': { title: 'Billing launch' },
} as const satisfies FindingEntries
