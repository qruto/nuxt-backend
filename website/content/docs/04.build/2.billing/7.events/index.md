---
title: React to billing events
description: "Run your own code when someone pays, changes their plan or gets a refund, and see who emails your customers about it."
kind: how-to
capability: billing
api: /docs/reference/api/billing
source: src/convex/billing/pipeline/route.ts
navigation:
  icon: i-lucide-zap
---

Plans, credits, gifts and invoices need no code of yours. To make something of your own happen after a payment, add a hook:

```ts [backend/backend.ts]
import { defineBackend } from 'nuxt-backend/server'
import { internal } from './_generated/api'
import catalog from './billing.catalog'
import { products } from './billing.generated'
import { config } from './config.generated'

export * from 'nuxt-backend/api'

export const backend = defineBackend({
  ...config,
  billing: { catalog, products },
  hooks: {
    'billing:event': async (ctx, event) => {
      if (event.type === 'order.paid') {
        await ctx.runMutation(internal.library.unlock, { workspaceId: event.entityId, eventId: event.id })
      }
    },
  },
})
```

`internal.library.unlock` is your own code. It runs after your app has recorded the payment, so the new plan and the new credits are already there.

## Run your code on an event

| `event.type` | When |
|---|---|
| `order.paid` | A plan, a renewal or a pack was paid |
| `order.refunded` | Money went back, or a refund failed later (`event.change` is `order.refund_failed`) |
| `order.disputed` | Someone disputed the payment with their bank, or the dispute was won or lost |
| `subscription.updated` | A plan started, changed, renewed, paused, was cancelled or ended |

`event.change` says exactly what happened, such as `subscription.renewed` or `order.dispute_won`. `event.entityId` is who pays: the workspace, or the person when you [bill each person](/docs/build/billing/setup#bill-each-person).

::warning
Your hook may run twice for one event. If it throws, or runs longer than two minutes, it runs again after 30 seconds, 2 minutes, 10 minutes and an hour. For longer work, schedule an action of your own from it. Save `event.id` with what you do, and skip an id you have already seen.
::

[Hooks](/docs/reference/backend/hooks) has the exact rules.

## What happens to a payment

1. The provider sends a signed webhook to `/billing/events`. A delivery with a wrong signature is refused.
2. Your app writes the order, the plan and the credits in one step. A delivery that comes twice changes nothing the second time, and an old one that arrives late can't undo a newer one.
3. Then come the notices, the emails, the gifts and your hook.

[The delivery log](/docs/ship/security/webhooks#the-delivery-log) shows each webhook, and you can [run one again](/docs/ship/security/webhooks#replay-a-delivery).

## Lifecycle events

Some moments need a message or a reminder. Turn on what you want:

```ts [backend/backend.ts]
export const backend = defineBackend({
  ...config,
  billing: {
    catalog,
    products,
    lifecycle: {
      abandonedCheckout: true,
      renewalReminders: true,
      withdrawal: true,
    },
  },
})
```

| Option | What it does |
|---|---|
| `abandonedCheckout` | Records when someone leaves a checkout without paying. The [`checkoutAbandoned` email](/docs/build/growth/engage/lifecycle-emails) starts from it, only for people who agreed to marketing |
| `renewalReminders` | Emails a yearly reminder of the terms to people who pay by the month. California asks for it |
| `withdrawal` | Adds the EU withdrawal button, with a receipt by email. `{ notify }` emails your team about each plan to refund ([Follow subscription law](/docs/ship/compliance/subscriptions)) |
| `saveOffers` | Offers something before a cancellation ([Handle cancellations](/docs/build/growth/engage/cancel-flow)) |

A failed payment needs no option. Everyone who can pay sees a notice until it is settled.

## Who emails the customer

The provider sells to your customer, so it writes to them about money. Your app doesn't repeat it, so nobody gets two emails about one payment.

| Message | Who sends it |
|---|---|
| Receipts, renewals, failed payments, cancellations | The provider |
| A gift, for the person who gets it | Your app ([Gifts](/docs/build/growth/offers/gifts#the-notification-email)) |
| A gifted plan or a free trial without a card is about to end | Your app ([Plan passes](/docs/build/growth/offers/plan-passes)) |
| The yearly reminder and the withdrawal receipt | Your app, if you turned them on above |
| Credits run low, a plan changed, a gift was claimed | Your app, in its [inbox](/docs/build/email/notifications), never by email |

::warning
Check that your provider sends its emails, and keep them on. Without them people get no receipt, and no warning before they pay again. For failed payments, Stripe and Dodo have a switch to turn on, and Creem needs a question to its support. Each provider's page has the step: [Polar](/docs/build/billing/providers/polar#customer-emails), [Stripe](/docs/build/billing/providers/stripe#customer-emails), [Dodo](/docs/build/billing/providers/dodo#customer-emails), [Creem](/docs/build/billing/providers/creem#customer-emails). Which reminders the law asks for depends on where your customers live ([Follow subscription law](/docs/ship/compliance/subscriptions)). This is not legal advice.
::

The gift notice includes no offers, and neither does any other message about a purchase. For marketing, use [announcements](/docs/build/growth/engage/announcements), which go only to people who agreed. You can restyle what your app sends with [email templates](/docs/build/email/templates), and what the provider sends in its dashboard.

## On the activity trail

Billing writes what happened to the workspace's [activity trail](/docs/build/auth/admin/audit-log), with who did it:

| When | Recorded as |
|---|---|
| Someone opens a checkout, or changes the plan | `billing.checkout_started`, `billing.plan_changed` |
| A plan starts, changes, is cancelled, fails to renew or ends | `billing.subscription_created`, `billing.subscription_updated`, `billing.subscription_canceled`, `billing.subscription_past_due`, `billing.subscription_revoked` |
| A second plan was [paid by mistake](/docs/build/billing/subscriptions/checkout#good-to-know), cancelled and refunded | `billing.extra_subscription_ended` |
| Money comes in or goes back | `billing.order_paid`, `billing.order_refunded`, `billing.refund_issued` |
| Credits run low or out | `billing.credits_low`, `billing.credits_exhausted` |
| A gift is bought, claimed or refunded | `gift.purchased`, `gift.claimed`, `gift.refunded` |
| A checkout is left, or a trial without a card starts | `billing.checkout_abandoned`, `billing.trial_pass_started` |
| Someone gets or takes a save offer, or withdraws | `billing.save_offer_made`, `billing.save_offer_accepted`, `billing.contract_withdrawn` |

The owner and admins of the workspace can read it, and so can your app's administrators. It holds ids and amounts, never an address or a name. Things that cost nothing, such as the free plan, aren't recorded. [All events](/docs/reference/backend/events#backend-events) lists what each includes.

## When webhooks don't arrive

| What you see | What to do |
|---|---|
| The provider gets `503` | The deployment has no secret. Run `npx nuxt-backend billing sync` |
| The provider gets `403` | The secret is another one. Run `npx nuxt-backend billing sync --force` |
| Nothing arrives on your own machine | The provider can't reach it. Use a [tunnel](/docs/start/dev-loop#let-a-provider-reach-your-machine) |
| Many failed in a row | Some providers stop sending. Check their dashboard, then [send the missed ones again](/docs/ship/security/webhooks#replay-a-delivery) |

`npx nuxt-backend doctor --only billing` finds most of these for you.

## Good to know

- **Events have the same names on every provider.** So your hook stays the same if you change provider.
- **An event your app has no use for** is answered `200`, logged as `ok`, and changes nothing.

## Test it

1. Buy a pack on `/pricing` with your provider's [test card](/docs/test/sandboxes#billing-in-a-sandbox).
2. Look at the delivery in the [delivery log](/docs/ship/security/webhooks#the-delivery-log), and check that your code ran.
3. [Run the delivery again](/docs/ship/security/webhooks#replay-a-delivery). Your code should change nothing the second time.

## Related

- [Protect webhooks](/docs/ship/security/webhooks): secrets, signatures and the delivery log.
- [Send lifecycle emails](/docs/build/growth/engage/lifecycle-emails): messages that start from these events.
- [Record and review activity](/docs/build/auth/admin/audit-log): read the trail, and send it elsewhere.
- [Hooks](/docs/reference/backend/hooks): every hook, and what each promises.
