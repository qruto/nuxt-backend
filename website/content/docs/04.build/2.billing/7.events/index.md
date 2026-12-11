---
title: React to billing events
description: "Run your own code when a payment, a plan change or a refund lands, once billing's records hold it: the billing:event hook, on every provider, and billing's rows on the activity trail."
kind: how-to
capability: billing
api: /docs/reference/api/billing
source: src/convex/billing/pipeline/route.ts
navigation:
  icon: i-lucide-zap
---

When someone pays, upgrades or gets a refund, your app may need to act: unlock a project, send a welcome, record the sale.

- **Polar does natively:** it reports every change to the deployment's `/billing/events` route as a signed webhook, retries a failed delivery, and disables an endpoint after 10 failures in a row. Secrets created on or after 2026-09-08 sign with Standard Webhooks, the only scheme the package accepts; older ones sign with Polar's own HMAC (checked on 2026-10-25), so rotate them ([Polar](/docs/services/polar#link-it)).
- **The package adds:** it verifies the signature, drops a replay, reads each event back from the provider, brings the subscription, order and credit records up to date in one pipeline, fulfils gifts, and records the change on the [activity trail](#on-the-activity-trail).

Your hook runs after that, on the change as the records hold it, in the package's own words on every provider: plans, features and credits already read the new state inside it.

## Run your code on an event

Pass a `billing:event` hook to `defineBackend`:

```ts [backend/backend.ts]
export const backend = defineBackend({
  // …
  hooks: {
    'billing:event': async (ctx, event) => {
      // The order is recorded and its credits granted: provision what it bought.
      if (event.type === 'order.paid') await ctx.runMutation(internal.onboarding.markPaid, { orderId: event.order.id })
    },
  },
})
```

It hears `subscription.updated` for every change of a subscription, `order.paid`, and `order.refunded` or `order.disputed`, each with the object as the records hold it; `change` names what changed (`subscription.renewed`, `order.dispute_won`, …). It runs from the billing outbox, so a hook that throws hears the same change again later, with the same `event.id`: key what it starts on that id. [Hooks and guarantees](/docs/reference/backend/hooks) has the whole promise. [`registerBackendRoutes`](/docs/ship/security/webhooks) mounts the webhook route with its secret, `BILLING_WEBHOOK_SECRET`.

## Lifecycle events

Two of Polar's events carry moments a subscription business acts on:

| Event | Polar sends it when | What the app usually does |
|---|---|---|
| `checkout.expired` | A checkout reaches its expiry without being completed | Remind the person once, if they agreed to hear from you |
| `subscription.past_due` | A renewal payment fails; Polar retries over 21 days | Tell every billing manager in the app, with a link to the portal |

`setupBilling({ lifecycle })` handles them for you, as below.

```ts [backend/billing.ts]
export const billing = setupBilling(components, {
  catalog,
  email,
  audit,
  lifecycle: {
    abandonedCheckout: true,                       // checkout.expired → the checkoutAbandoned lifecycle email, once
    renewalReminders: true,                        // the yearly reminder Polar doesn't send for short cycles
    withdrawal: true,                              // the EU withdrawal button, where Polar doesn't provide one
  },
})
```

- **`abandonedCheckout`** records `billing.checkout_abandoned` once per checkout that expired unpaid, with the person who opened it as its actor: what the `checkoutAbandoned` flow of [Send lifecycle emails](/docs/build/growth/engage/lifecycle-emails) starts from, only for an address with marketing consent. A free checkout records nothing.
- **`subscription.past_due`** needs no switch: it records `billing.subscription_past_due`, and the `past-due` notice of the app-wide notices region shows to the entity's billing managers while the status is `past_due`, and goes on recovery ([When a payment fails](/docs/build/billing/subscriptions#when-a-payment-fails)).
- **`renewalReminders`** sends the annual reminder of a renewing subscription's terms that California's auto-renewal law asks for, to subscriptions Polar sends no reminder to ([Customer emails and notifications](/docs/build/billing/events/customer-emails)).
- **`saveOffers`** and **`withdrawal`** belong to the [cancel flow](/docs/build/growth/engage/cancel-flow) and to [Follow subscription law](/docs/ship/compliance/subscriptions).

## On the activity trail

Billing also records its own events on the app's activity trail: who opened a checkout, who changed the plan, what the provider reported. Each one is a row for the billing entity, read by its workspace's owners and admins (or by the account billed on its own) and by administrators. Each row is handed to your `setupAudit({ onEvent })` action:

| Recorded when | Kinds |
|---|---|
| A billing manager opens a checkout, or changes, cancels, pauses or resumes the plan | `billing.checkout_started`, `billing.plan_changed` |
| The cancel flow makes a save offer, and a billing manager takes it; a billing manager withdraws within 14 days | `billing.save_offer_made`, `billing.save_offer_accepted`, `billing.contract_withdrawn` |
| A checkout expires unpaid, with `lifecycle.abandonedCheckout`; a new workspace starts a reverse trial | `billing.checkout_abandoned`, `billing.trial_pass_started` |
| A verified delivery reports a paid subscription, an order or a refund | `billing.subscription_created`, `billing.subscription_updated`, `billing.subscription_canceled` (with the customer's `reason`), `billing.subscription_past_due`, `billing.subscription_revoked`, `billing.order_paid`, `billing.order_refunded` |
| An administrator refunds an order | `billing.refund_issued` |
| A metered spend takes a balance to its low mark, or to zero | `billing.credits_low`, `billing.credits_exhausted` |
| A gift is paid for, claimed, or refunded before its claim | `gift.purchased`, `gift.claimed`, `gift.refunded` |

The scaffold passes `audit` to `setupBilling`, which is how these reach `onEvent`. Without it they are still recorded, on the component's own trail.

Some things record nothing:

- a free plan's own lifecycle: its $0 subscriptions and orders;
- an order that charged nothing, such as a gift's claim.

Recording never fails what it records: a row that could not be written leaves `audit.record_failed` in the deployment's log. A row holds ids and amounts, never an address or a name. The [events reference](/docs/reference/backend/events#backend-events) has each kind's data and the channels it may notify on: billing kinds notify in the app only, never by email ([Customer emails and notifications](/docs/build/billing/events/customer-emails)).

## Events the package does not read

`billing sync` subscribes the endpoint to the events the pipeline reads, and no others. A verified delivery of any other type, such as an event newer than the package, is answered `202` and recorded as ignored in the delivery log, so the provider never retries it in a loop.

## What happens when…

| Symptom | Fix |
|---|---|
| Deliveries answer `503` | `BILLING_WEBHOOK_SECRET` is not set on the deployment: see [`billing-webhook-secret`](/docs/reference/cli/diagnostics#billing-webhook-secret). |
| Deliveries answer `403` | The deployment's secret is not the endpoint's: run `npx nuxt-backend billing sync --force` to store the endpoint's own. |
| Your hook's work happens twice | A hook that threw hears the change again: key what it starts on `event.id`. |
| An event type is newer than the package | It is answered `202`, logged as ignored and never retried |
| Ten deliveries in a row fail | Polar disables the endpoint and emails your organization; [Replay a webhook delivery](/docs/ship/operate/replay) resends what was missed |

## Limits

- **At least once.** The hook must be idempotent: key what it starts on `event.id`.
- **Webhooks need a reachable URL.** A local deployment gets none without a tunnel.
- **No email from billing events.** Billing, gift and referral kinds notify in the app only ([Customer emails and notifications](/docs/build/billing/events/customer-emails)).

## Test it

Test on Polar's sandbox, where every event is real and no money moves ([Develop with real sandboxes](/docs/develop/sandboxes#billing-on-polars-sandbox)):

1. Buy a plan or a pack on `/pricing` with the test card `4242 4242 4242 4242`.
2. Watch the delivery arrive in the delivery log: the admin console's Webhooks tab, or `getWebhookDeliveries` for administrators ([The delivery log](/docs/ship/security/webhooks#the-delivery-log)).
3. To run it again, redeliver the event from the provider's webhook dashboard. The admin console [replays a delivery](/docs/ship/operate/replay) too.

Polar's webhooks need a URL they can reach. A cloud dev deployment has one. A local deployment does not: there the return from checkout refreshes the entitlements once, and the provider's changes land only when a tunnel forwards the deliveries (`npx nuxt-backend billing sync --webhook https://your-tunnel-host/billing/events`).

## Related

- [Polar](/docs/services/polar): the webhook endpoint, its secret and the sandbox.
- [Register webhooks](/docs/ship/security/webhooks): every route the backend mounts, its secret and the delivery log.
- [Customer emails and notifications](/docs/build/billing/events/customer-emails): who tells the customer about each change.
- [Record and review activity](/docs/build/auth/admin/audit-log): the trail these events are recorded on, and `onEvent`.
- [Events reference](/docs/reference/backend/events#billing-events): what the package does with each provider event.
