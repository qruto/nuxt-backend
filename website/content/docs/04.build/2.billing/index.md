---
title: "Billing and credits"
description: "Sell plans and credits: write what you sell in one file, push it to a payment provider, and let your functions check who has paid. Tax, cards and invoices are the provider's work."
kind: landing
api: /docs/reference/api/billing
source: src/convex/billing/index.ts
navigation:
  title: Overview
  icon: i-pixelarticons-compass
---

You write what you sell in one file. A command pushes it to your payment provider, and your app has a pricing page, a checkout and a live balance:

```ts [backend/billing.catalog.ts]
import { defineCatalog } from 'nuxt-backend/billing'

export default defineCatalog({
  meters: { credits: {} },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 30 } },
    studio: {
      name: 'Studio',
      prices: { month: 1200, year: 12000 }, // in cents
      credits: { meter: 'credits', units: 400 },
      features: ['priority_queue'],
    },
  },
  packs: {
    credits100: { name: '100 credits', price: 500, credits: { meter: 'credits', units: 100 } },
  },
  features: { priority_queue: { description: 'Your strips start drawing first' } },
})
```

The provider is the merchant of record: it sells to your customer in its own name, takes the card, pays the sales tax and sends the receipt. [Polar](/docs/build/billing/providers/polar) is the default. Stripe, Dodo and Creem work with the same code ([Choose a provider](/docs/build/billing/providers)).

## Turn it on

Four steps take you to a first test payment:

1. Run `npx nuxt-backend add billing --catalog` with what you sell: `subscription`, `ai-credits`, `lifetime`, `team` or `api`. It writes plans that fit and turns billing on in `backend/backend.ts` ([Set up billing](/docs/build/billing/setup#pick-a-first-catalog)).
2. Put your provider's test token in `.env.local` as `BILLING_ACCESS_TOKEN` ([Polar](/docs/build/billing/providers/polar#link-it)).
3. Run `npx nuxt-backend env push`, then `npx nuxt-backend billing sync`.
4. Open `/pricing` and pay with the test card `4242 4242 4242 4242`. On Creem it is `4111 1111 1111 1111`.

## Choose how you charge

Decide this before you write the catalog. You can mix them.

| You charge for | In the catalog | Good for |
|---|---|---|
| Access, every month or year | A plan with `prices` | Features people use every day |
| Use, paid up front | `packs` of credits | Work that costs you money each time, such as AI |
| A feature or a plan, paid once | A pack with `features` or a `plan` ([Sell a feature or lifetime access](/docs/build/billing/subscriptions/one-time)) | Tools people use now and then, and people who don't want a subscription |
| Both | A plan with `credits` | An allowance each month, and packs for those who need more |
| Use past the allowance, paid after | A plan with `usage`. Polar only | Work that can't stop at zero ([Usage past the balance](/docs/build/billing/credits#usage-past-the-balance)) |
| Nothing yet | A plan with `prices: { month: 0 }` | Letting people try before they pay ([The free plan](/docs/build/billing/catalog#the-free-plan)) |

If you can't decide, start with one of the [ready catalogs](/docs/build/billing/setup#pick-a-first-catalog) and change it as you learn. A yearly price beside the monthly one needs no extra work, because the pricing page shows the switch and what the year saves.

## Who pays

The workspace pays. Its members share one plan and one balance, and only its owner, admins and [other billing managers](/docs/build/billing/setup#who-may-buy-for-a-workspace) can buy. For an app people buy for themselves, let [each person pay](/docs/build/billing/setup#bill-each-person) instead. The price never depends on the number of members.

## How it works

Your catalog goes out to the provider, and each payment comes back to your deployment:

```text
billing.catalog.ts ── billing sync ──▶ products at the provider
                                              │
       a plan or a pack ──▶ the provider's checkout ──▶ paid
                                                         │
                                       /billing/events (signed webhook)
                                                         │
                                    records in your deployment
                                    (plan, features, balances, orders)
                                        │                     │
                                  your pages             your functions
```

Your pages and functions read the records in your own deployment, never the provider. So they are fast, they change on screen as soon as a payment arrives, and they keep working when the provider is down. What each plan grants comes from your catalog, and credits are kept in a ledger in your deployment.

When something is late or broken:

- **The webhook is slow.** Someone coming back from checkout has their payment read at once. Everyone else sees the change when the webhook arrives.
- **The webhook fails.** The provider sends it again, and a delivery that comes twice counts once. You can also [send one again](/docs/ship/security/webhooks#replay-a-delivery).
- **The provider is down.** Buying and changing a plan are refused as `unavailable`. Features, limits and credits still work.
- **The page can't read the plan.** Paid parts stay closed.

## Good to know

- **Test and live are separate.** Every deployment uses the provider's test mode unless `BACKEND_ENVIRONMENT` is `production`, so a preview never takes real money.
- **You can open before you sell.** Until production has its token and its catalog, the pricing page says "Plans open soon" ([Before billing launches](/docs/build/billing/setup#before-billing-launches)).
- **Credits are not money.** They pay for your service. Nobody can withdraw or transfer them.
- **A low balance never charges a card.** Credits come with a plan's period or from a pack someone buys. There is no automatic top-up.
- **On Polar and Stripe, people keep the price they already pay** when you change it in the catalog. On Dodo and Creem, the sync changes the product itself ([Sync](/docs/build/billing/catalog#sync)).

## What you get

Generated from the code, each name linked to its reference:

::what-you-get{area="billing"}
::

## In this section

::card-group
  :::card{icon="i-pixelarticons-plug" title="Set up billing" to="/docs/build/billing/setup"}
  Turn it on, decide who pays and who may buy, and go live.
  :::

  :::card{icon="i-pixelarticons-notebook" title="Define and sync your catalog" to="/docs/build/billing/catalog"}
  Plans, packs, features and limits in one file.
  :::

  :::card{icon="i-pixelarticons-label-alt-multiple" title="Customize the pricing page" to="/docs/build/billing/pricing-page"}
  The ready-made page, or one of your own.
  :::

  :::card{icon="i-pixelarticons-credit-card" title="Manage subscriptions" to="/docs/build/billing/subscriptions"}
  Checkout, plan changes, paid features, one-time purchases, limits and invoices.
  :::

  :::card{icon="i-pixelarticons-coins" title="Sell credits and top-ups" to="/docs/build/billing/credits"}
  Show a balance, sell packs, and spend from your functions.
  :::

  :::card{icon="i-pixelarticons-lock-open" title="Sell a feature or lifetime access" to="/docs/build/billing/subscriptions/one-time"}
  One payment, and it is theirs for good.
  :::

  :::card{icon="i-pixelarticons-zap" title="React to billing events" to="/docs/build/billing/events"}
  Run your code when someone pays, and see who emails whom.
  :::

  :::card{icon="i-pixelarticons-store" title="Choose a provider" to="/docs/build/billing/providers"}
  Polar, Stripe, Dodo or Creem: what each can do.
  :::
::

Promotions, gifts and referrals are under [Grow your app](/docs/build/growth#offers). What you earn is in [Measure growth](/docs/build/growth/measure#revenue).
