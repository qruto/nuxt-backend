---
title: Sell credits and top-ups
description: "Charge for what people use: give credits with a plan, sell more in packs, show the balance, and offer the right pack when someone runs out."
kind: how-to
capability: billing
demo: true
playground: /playground/settings
api: /docs/reference/api/composables#usecredits
source: src/runtime/billing/composables/use-credits.ts
navigation:
  icon: i-lucide-coins
---

A credit is one unit of what you sell: a generated page, a render, an export. Plans give some each month, packs add more, and your functions [spend them](/docs/build/billing/credits/spending).

Both come from your [catalog](/docs/build/billing/catalog):

```ts [backend/billing.catalog.ts]
meters: { credits: {} },
plans: {
  studio: { name: 'Studio', prices: { month: 1200 }, credits: { meter: 'credits', units: 400 } },
},
packs: {
  credits100: { name: '100 credits', price: 500, credits: { meter: 'credits', units: 100 } },
},
```

::demo-credits

## Read the balance and buy a pack

```vue [app/pages/credits.vue]
<script setup lang="ts">
const { balance, topUp } = useCredits({ meter: 'credits' })
const { canManage } = useBilling()
</script>

<template>
  <p>{{ balance ?? '…' }} left</p>
  <button v-if="canManage" type="button" @click="topUp('credits100')">
    Buy 100 credits
  </button>
</template>
```

The balance is live: it goes down as functions spend and up when a payment arrives. `topUp` opens the [checkout](/docs/build/billing/subscriptions/checkout) for a pack.

| Field | What it says |
|---|---|
| `balance` | What is left. `undefined` while it loads or if it can't be read, so never show that as zero |
| `credited`, `consumed` | What came in, and what was used |
| `cycle`, `expiresAtCycleEnd` | When the plan's period ends, and whether the rest is lost then |
| `overage` | What was used [past the balance](#usage-past-the-balance) |

The settings page already shows the balance, the packs and the usage.

## Warn before the balance runs out

Your app shows a notice when the balance drops below ten, with a button for the pack that fits. Change the number:

```ts [app/app.config.ts]
export default defineAppConfig({
  backend: {
    billing: { lowCreditsThreshold: 25 },
  },
})
```

It is one of the [app notices](/docs/build/ui/app-shell#notices), and only people who can buy see it.

## Out of credits

When a function needs more than is left, it refuses with `insufficient_credits`, and says how much was needed:

```vue [app/components/OutOfCredits.vue]
<script setup lang="ts">
const props = defineProps<{ need: number, balance: number }>()
const { packFor } = usePricing()
const { topUp } = useCredits()
const { canManage } = useBilling()
const pack = computed(() => packFor(props.need - props.balance, 'credits'))
</script>

<template>
  <p role="alert">
    This needs {{ need }} credits, and you have {{ balance }}.
  </p>
  <button v-if="canManage && pack" type="button" @click="topUp(pack.key)">
    Buy {{ pack.name }}
  </button>
  <NuxtLink v-else to="/pricing">
    See plans and packs
  </NuxtLink>
</template>
```

`packFor` finds the smallest pack that is enough. Get `need` and `balance` from the error with [`getBackendError(error)`](/docs/reference/backend/errors#insufficient_credits).

## When credits arrive and expire

| Credits from | Arrive | Expire |
|---|---|---|
| The free plan | Each calendar month | When the next month's arrive |
| A monthly plan | With each payment | When the next period's arrive |
| A yearly plan | All twelve months at once, when the year is paid | When the year ends |
| A pack | When it is paid | Never |
| [Welcome credits](/docs/build/billing/catalog#welcome-credits) | Once, at the start | Never |

With `rollover: true` in a plan's `credits`, what is left stays. While a payment is failing, a plan gives no new credits.

### Grant credits every month on a yearly plan

A whole year of credits at once is a lot to hand out, and easy to use up in a week. `meterCycle: 'month'` spreads them:

```ts [backend/billing.catalog.ts]
creator: {
  name: 'Creator',
  prices: { month: 1200, year: 12000 },
  credits: { meter: 'credits', units: 500 },
  meterCycle: 'month', // 500 each month, also for those who pay by the year
},
```

It works with every provider. On Polar, set it before the first sync of the yearly price, as Polar can't change it later.

## Usage past the balance

Normally work stops at zero. If it can't, let people on one plan go on and pay for the extra at the end of the month. This needs [Polar](/docs/build/billing/providers/polar), the only provider here that bills it.

Give the plan a price for each extra credit, and a feature to recognise it by:

```ts [backend/billing.catalog.ts]
plans: {
  studio: {
    name: 'Studio',
    prices: { month: 2900 },
    credits: { meter: 'credits', units: 500 },
    usage: [{ meter: 'credits', unitAmount: 5, cap: 5000 }], // 5 cents a credit, 50.00 at most
    features: ['overage'],
  },
},
features: { overage: { description: 'Go on past your credits' } },
```

Then allow it when you spend:

```ts [backend/chapters.ts]
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { backend, member } from './backend'

export const generateChapter = member.action({
  args: { storyId: v.id('stories') },
  returns: v.null(),
  handler: async (ctx, { storyId }) => {
    const reservation = await backend.billing.reserveCredits(ctx, {
      meter: 'credits',
      value: 10,
      allowOverage: await backend.billing.hasFeature(ctx, 'overage'),
    })
    try {
      await ctx.runAction(internal.chapters.write, { storyId })
      await backend.billing.settleSpend(ctx, reservation)
    }
    catch (error) {
      await backend.billing.releaseSpend(ctx, reservation)
      throw error
    }
    return null
  },
})
```

Someone who used 520 of 500 credits pays for 20. Show them where they stand with `useCredits().overage`, so the bill is no surprise.

::warning
Allow it only for plans with a `usage` price. Without one the balance goes below zero and nobody pays. And `cap` limits the bill, not the use: past it your customer goes on for free. To stop them, refuse in your own function.
::

## Good to know

- **Nobody is charged on their own.** There is no automatic top-up.
- **Credits stay where they are.** They can't be moved to another workspace or paid out. To give some to someone else, sell them as a [gift](/docs/build/growth/offers/gifts).
- **A refund takes the order's credits back**, in the same share as the money and as far as they are still there ([Credits after a refund](/docs/build/billing/subscriptions/orders#credits-after-a-refund)).
- **A balance that doesn't move after paying** means the webhook didn't arrive. `refresh()` reads it from the provider.
- **Pages rather than credits?** [Name the unit](/docs/build/billing/catalog#name-the-unit-a-meter-counts) once, and every component says it.

## Test it

```ts [test/app/credits.test.ts]
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { mockBackend, resetBackendMock } from 'nuxt-backend/test-utils'
import { afterEach, expect, test } from 'vitest'
import CreditsPage from '~/pages/credits.vue'

afterEach(() => resetBackendMock())

test('the page shows what is left', async () => {
  mockBackend({
    queries: {
      'backend:getCredits': { meters: [{ meterId: 'credits', name: 'credits', consumedUnits: 480, creditedUnits: 500, balance: 20 }] },
    },
  })
  const page = await mountSuspended(CreditsPage)
  expect(page.text()).toContain('20 left')
})
```

Then buy a pack on `/pricing` with your provider's [test card](/docs/test/sandboxes#billing-in-a-sandbox), and watch the balance move.

## Related

- [Spend credits in your functions](/docs/build/billing/credits/spending): the server side.
- [Meter an AI action](/docs/build/ai/metered-actions): model calls that spend credits.
- [Show orders, invoices and usage](/docs/build/billing/subscriptions/orders): where the credits went.
- [`useCredits`](/docs/reference/api/composables#usecredits): every field and option.
