---
title: Run a promotion
description: "Write a discount in your catalog: 20% off for three months, or a price only your early users get. Show its real terms, apply it at checkout or to someone who already subscribes, and share a link that applies it and records which campaign brought the customer."
kind: how-to
capability: billing
api: /docs/reference/api/billing
source: src/convex/billing/catalog.ts
navigation:
  title: Promotions
  icon: i-pixelarticons-percent
---

A promotion is a discount with its own terms: how much, for how long, on which plans, and until when people can take it. Write it in your [catalog](/docs/build/billing/catalog):

```ts [backend/billing.catalog.ts]
import { defineCatalog } from 'nuxt-backend/billing'

export default defineCatalog({
  plans: {
    studio: { name: 'Studio', prices: { month: 1200, year: 12000 } },
  },
  discounts: {
    launch: {
      name: 'Launch offer',
      percentOff: 20,
      duration: { months: 3 },
      code: 'LAUNCH20',
      perCustomer: 1,
      endsAt: '2027-01-31T23:59:59Z',
      products: { plans: ['studio'], interval: 'month' },
    },
  },
})
```

Push it with `npx nuxt-backend billing sync`, and show it on your pricing page:

```vue [app/pages/pricing.vue]
<template>
  <PricingTable discount="launch" />
</template>
```

The page now says "20% off for 3 months, then $12/mo" and "Offer ends Jan 31, 2027". Whoever subscribes there gets it.

::note
Promotions work with every provider. A few details differ on [Stripe](/docs/build/billing/providers/stripe#what-differs), [Dodo](/docs/build/billing/providers/dodo#what-differs) and [Creem](/docs/build/billing/providers/creem#what-differs).
::

## Declare it

These fields set the terms:

| Field | What it means |
|---|---|
| `percentOff` or `amountOff` | 20 for 20%, or an amount in cents. With several currencies, give an amount for each: `{ usd: 500, eur: 450 }` |
| `duration` | `'once'` for the first payment, `{ months: 3 }`, or `'forever'` |
| `products` | The plans and packs it is for. It can't be used on anything else |
| `code` | 3 to 64 letters and digits. Anyone who has the code can use it. Without a code, only your server can apply the discount |
| `maxRedemptions`, `perCustomer` | How often it can be used, in all and by one customer |
| `startsAt`, `endsAt` | When people can take it. Those who did keep it for its whole duration |

A yearly price is paid once a year, so `once` covers the whole first year. A number of months on a yearly price has to be a whole year, such as 12.

::warning
A code without `perCustomer`, `maxRedemptions` or `endsAt` can end up on coupon sites. The sync warns you.
::

## Push it

`npx nuxt-backend billing sync` creates the discount, and updates it when you change it. Once someone has used it, its amount and its duration can't change. The sync then reports `drift`: write the new terms under a new name, and end the old one.

To end it early, add `retired: true` and sync. Nobody new can take it, and its code is free again. Don't delete it from the file instead: people could still use it.

## Apply it at checkout

A button of your own names the promotion:

```vue [app/pages/launch.vue]
<script setup lang="ts">
const { checkout } = useBilling()
</script>

<template>
  <button type="button" @click="checkout({ plan: 'studio' }, { discount: 'launch' })">
    Get Studio at 20% off
  </button>
</template>
```

If the offer has ended or this person already used it, the checkout doesn't open. It's refused as `invalid_input` with `reason: 'discount_refused'`, so nobody lands on a payment page with a price they didn't expect. Tell the person, then call it again without the discount to sell at the normal price. The pricing page does this by itself: it takes the offer off the cards, says why, and the next click buys at the normal price. Only one discount counts at a time.

To put it in a newsletter, share a [campaign link](#share-campaign-links).

## Share campaign links

Add the code and the campaign to the address of your pricing page:

```text
https://example.com/pricing?discount=LAUNCH20&utm_source=newsletter&utm_medium=email&utm_campaign=autumn
```

Someone who follows it sees the offer, signs in and pays with the discount. The order records the campaign.

### What the link carries

Each part after the `?` is optional:

- **`discount`** is the code of a promotion. Leave it out if you only want to see where people came from.
- **`utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`** say where the link was. Other tools use the same names. Describe the campaign in them, never the person.

An old link keeps working. When the code has ended, people see and pay the normal price, and nothing tells them a discount failed.

### Use it in your own checkout buttons

The pricing page reads the link by itself. On a page of yours, pass it on:

```vue [app/pages/launch.vue]
<script setup lang="ts">
const { checkoutOptions, attribution } = useCampaign()
const { checkout } = useBilling()
</script>

<template>
  <p v-if="attribution?.campaign === 'autumn'">
    Welcome, newsletter readers.
  </p>
  <button type="button" @click="checkout({ plan: 'studio' }, checkoutOptions)">
    Get Studio
  </button>
</template>
```

Here too, a code that no longer works refuses the checkout with `reason: 'discount_refused'`. Say so, then call `checkout` again without the code.

### Read the results

You find the campaign in three places:

- **In your admin console**, [Measure growth](/docs/build/growth/measure#see-where-they-came-from) shows how many people each campaign brought, up to the first payment.
- **At the provider**, each order has the `utm_` values.
- **In your own code**, the [billing hook](/docs/build/billing/events#run-your-code-on-an-event) has them:

```ts [backend/backend.ts]
hooks: {
  'billing:event': async (ctx, event) => {
    if (event.type !== 'order.paid') return
    const campaign = event.order.metadata.utm_campaign
    if (campaign) await ctx.runMutation(internal.campaigns.count, { campaign, eventId: event.id })
  },
},
```

### Test a campaign link

This test checks that the campaign is still in the address after a click on the sign-in button:

```ts [tests/campaign.spec.ts]
import { expect, test } from '@playwright/test'

test('a campaign survives the sign-in', async ({ page }) => {
  await page.goto('/pricing?discount=LAUNCH20&utm_source=newsletter&utm_campaign=autumn')
  await page.getByRole('button', { name: /sign in to subscribe/i }).first().click()
  await expect(page).toHaveURL(/utm_campaign/)
})
```

Then pay with the test card, and find `utm_campaign` on the order in your provider's dashboard.

## Pick one per customer

Some prices aren't for everyone, such as one for people who joined before your launch. Leave out the `code`, and let your server decide:

```ts [backend/backend.ts]
const LAUNCH = Date.parse('2027-01-15T00:00:00Z')

export const backend = defineBackend({
  ...config,
  billing: {
    catalog,
    products,
    checkoutDiscount: async (ctx, { userId }) => {
      const joinedAt = await ctx.runQuery(internal.members.joinedAt, { userId })
      return joinedAt !== null && joinedAt < LAUNCH ? 'founder' : null
    },
  },
})
```

It runs for each checkout of a plan that names no discount. `internal.members.joinedAt` is a query you write. If the discount has ended by then, the checkout opens at the normal price.

For one checkout, [pass `discount` from your own function](/docs/build/billing/subscriptions/checkout#a-different-trial-or-discount-from-the-server).

## Put one on a subscription

For someone who already pays, your server can take something off the next payments. This needs [Polar or Stripe](/docs/build/billing/providers#capabilities):

```ts [backend/offers.ts]
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction } from './_generated/server'
import { backend } from './backend'

export const thankYou = internalAction({
  args: { workspaceId: v.string() },
  returns: v.null(),
  handler: async (ctx, { workspaceId }) => {
    const first = await ctx.runMutation(internal.offers.claimOnce, { workspaceId })
    if (first) await backend.billing.applyDiscount(ctx, { entityId: workspaceId, discount: 'thanks' })
    return null
  },
})
```

`applyDiscount` checks nobody, so decide first who gets it. It also doesn't count `perCustomer`, so keep your own note of who had it, as `claimOnce` does here. It replaces a discount the person already has. `discount: null` takes it away.

To make an offer when someone cancels, use the [cancel flow](/docs/build/growth/engage/cancel-flow).

## List and remove

Your provider can also have discounts that someone made by hand in its dashboard. Clean them up from a server function:

```ts
const page = await backend.billing.discounts.list({ query: 'LAUNCH20', limit: 20 })
await backend.billing.discounts.remove(discountId)
```

For a discount in your catalog, use `retired: true` instead. People who already have it keep it, though Creem doesn't promise that.

## Keep it honest

An offer that isn't true is against consumer law in many countries. The ready-made page keeps these rules, so keep them on yours:

- **Show the real end.** Don't move `endsAt` later once the offer runs, and don't use a clock that starts again. If you want more time, make a new offer.
- **Show what comes after.** Say what people pay when the offer is over.
- **Don't invent an old price.** Never cross out a price that nobody paid.
- **One price list for all.** To try a lower price with some people, give them a promotion and call it that.
- **Keep offers out of receipts and sign-in codes.**

This is not legal advice ([Subscription law](/docs/ship/compliance/subscriptions)).

## Good to know

- **People who already subscribe don't see the promotion**, because switching plans takes no discount.
- **It stays with the subscription** when someone changes plan, also to a plan it wasn't for. `doctor` warns you when that can happen in the provider's portal.
- **Cancelling ends it.** Someone who comes back after the offer pays the normal price.
- **Campaign links set no cookie.** The campaign stays in the address and is gone when the visitor leaves. Say in your privacy notice that the values go to your payment provider with an order.
- **A `utm_` value is cut at 100 characters.**
- **A code is public.** Anyone who knows it can use it, and see its offer on the pricing page. For an offer meant for a few people, leave the `code` out and apply the discount on your server.
- **Ten wrong codes from one account** at checkout, and codes are refused until an hour after the first ([Rate limits](/docs/ship/security/rate-limits)).
- **Clicks on a campaign link aren't counted here.** Your newsletter tool does that.

## Test it

```ts [tests/promotion.spec.ts]
import { expect, test } from '@playwright/test'

test('the launch offer shows its real terms', async ({ page }) => {
  await page.goto('/pricing?discount=LAUNCH20')
  await expect(page.getByText('20% off for 3 months, then $12/mo')).toBeVisible()
  await expect(page.getByText('Offer ends Jan 31, 2027')).toBeVisible()
})
```

Then pay with the test card in the sandbox, and look for the discount on the order ([Run end-to-end tests](/docs/test/e2e)).

## Related

- [Customize the pricing page](/docs/build/billing/pricing-page): where the offer shows.
- [Handle cancellations and win people back](/docs/build/growth/engage/cancel-flow): an offer for people who leave.
- [Catalog files](/docs/reference/configuration/catalogs): every field of a discount.
- [Measure growth](/docs/build/growth/measure): which campaign brought paying people.
