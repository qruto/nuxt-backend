---
title: Sell and spend credits
description: "Charge for what people use: give credits with a plan, sell more in packs, show the balance, spend them in your functions only when the work succeeds, and offer the right pack when someone runs out."
kind: how-to
capability: billing
demo: true
playground: /playground/settings
api: /docs/reference/api/composables#usecredits
source: src/runtime/billing/composables/use-credits.ts
navigation:
  icon: i-lucide-coins
---

A credit is one unit of what you sell: a generated page, a render, an export. Plans give some each month, packs add more, and your functions [spend them](#spend-credits-in-your-functions).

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
::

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

## Spend credits in your functions

For short work that rarely fails, take the credits before you start:

```ts [backend/strips.ts]
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { backend, member } from './backend'

export const generatePanel = member.action({
  args: { prompt: v.string() },
  returns: v.null(),
  handler: async (ctx, { prompt }) => {
    await backend.billing.spendCredits(ctx, { meter: 'credits', value: 1, name: 'Panel' })
    await ctx.runAction(internal.strips.draw, { prompt, workspaceId: ctx.workspace.id })
    return null
  },
})
```

Someone without enough credits gets `insufficient_credits`, and nothing happens. `internal.strips.draw` is your own code. `name` is what people read in their usage history. Add `metadata: { stripId }` to keep notes of your own with the spend: up to 49 keys of at most 40 characters, with texts of up to 500 characters.

::note
For AI calls, start with [`ai.meteredAction`](/docs/build/ai/metered-actions). It spends in the same way, and limits the rate and the budget too.
::

### Reserve, run, settle

In the example above, someone whose drawing fails has paid for nothing. To charge only for work that succeeded, do it in three steps:

```ts [backend/strips.ts]
const reservation = await backend.billing.reserveCredits(ctx, { meter: 'credits', value: 5 })
try {
  const { pages } = await ctx.runAction(internal.strips.drawAll, { prompt })
  await backend.billing.settleSpend(ctx, reservation, { finalAmount: pages })
}
catch (error) {
  await backend.billing.releaseSpend(ctx, reservation)
  throw error
}
```

1. **Reserve** takes the credits off the balance at once. Two calls at the same moment can't both use the last credit.
2. **Settle** makes it final. If the work cost less, pass `finalAmount` and the rest goes back. It can't cost more than you reserved, so reserve the most it may cost.
3. **Release** gives everything back.

If your function crashes in between, the credits go back by themselves. The reservation lapses after ten minutes, and the balance gets them with the next spend, or within the hour.

Credits of a plan's month that ends while they are reserved can still pay for the work. What the work does not use of them is lost with the month, as the rest of it was.

### Hold credits for a queued job

Work that waits in a queue needs its credits held for longer. Say how long, up to a week:

```ts [backend/render.ts]
import { HOUR } from 'nuxt-backend/server'

const reservation = await backend.billing.reserveCredits(ctx, { meter: 'credits', value: 50, hold: 6 * HOUR })
```

The reservation is plain data. Save it on the job, then settle or release it when the job runs. [The job queue](/docs/build/ai/jobs/credits) does all of this for you.

If the work finishes after its reservation lapsed, `settleSpend` still charges it, once.

### Never charge twice

Name the work with an `externalId`, and a second spend under the same name takes nothing:

```ts
await backend.billing.spendCredits(ctx, { meter: 'credits', value: 1, externalId: `strip:${stripId}` })
```

So a retry is safe, however late it comes. Give each new piece of work a name of its own, or it is free.

### Give credits back

When the work was paid for but the person rejects it:

```ts
await backend.billing.refundCredits(ctx, { meter: 'credits', value: 5, externalId: `strip:${stripId}:refund` })
```

Here too, a second call with the same `externalId` does nothing. Credits that came out of the plan's month still end with that month.

### Sum meters vs count meters

Almost every app wants the default, `sum`: one call can spend any amount, and you can give credits back. A meter with `aggregation: 'count'` counts calls instead. Each spends exactly one, and nothing can be given back.

### Who may spend

Any member of the workspace that pays. An administrator visiting the account can't. In a job, where nobody is signed in, say whose credits to use:

```ts
await backend.billing.spendCredits(ctx, { meter: 'credits', value: 1, userId: workspaceId })
```

::warning
Never pass a `userId` that came from the browser. Anyone could spend someone else's credits with it.
::

### When a spend is refused

| Refused as | Because |
|---|---|
| `insufficient_credits` | Too few are left. The error includes `need` and `balance` |
| `not_ready` (`not_synced`) | The balance isn't known yet. Try again |
| `forbidden` | Not a member any more, or an administrator visiting the account |

### Test a spend

```ts [backend/strips.test.ts]
import { getBackendError } from 'nuxt-backend/server'
import { asUser, backendTest } from 'nuxt-backend/test'
import { expect, test } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'

const testApp = backendTest(schema, import.meta.glob('./**/*.ts'))

test('an admin visiting an account can\'t spend its credits', async () => {
  const support = await asUser(testApp(), { impersonatedBy: 'admin_1' })
  const refusal = await support.action(api.strips.generatePanel, { prompt: 'A cat in a cape' }).catch(getBackendError)
  expect(refusal).toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
})
```

[Test backend functions](/docs/test/functions) shows how to start a test with a balance.

## Out of credits

When a function needs more than is left, it refuses with `insufficient_credits`, and says how much was needed. Offer the pack that covers it:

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
| A yearly plan | All twelve months at once, when the year is paid. A free trial gives one month | When the year ends |
| A pack | When it is paid | Never |
| [Welcome credits](/docs/build/billing/catalog#welcome-credits) | Once, at the start | Never |

With `rollover: true` in a plan's `credits`, what is left stays. While a payment is failing, a plan gives no new credits. When Stripe gives up on it and keeps the subscription as unpaid, the plan's features and credits both end until it is paid.

A plan gives its credits once per paid period. Someone who switches to a bigger plan inside it keeps what they had left, and gets the difference between the two plans for the time that is left. From 500 to 2,000 credits halfway through the month adds 750, and the next payment gives the full 2,000. A smaller plan takes nothing away and adds nothing, so switching back and forth earns nothing.

When the switch starts a new period, as from monthly to yearly, that period gives its credits in full and what was left of the old one ends. On Dodo and Creem, every switch that is paid at once starts one.

### Grant credits every month on a yearly plan

A yearly plan grants a whole year of credits at once, and someone can use them all in the first week. `meterCycle: 'month'` spreads them:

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

Then allow it when you spend, with `allowOverage`:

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
Allow it only for plans with a `usage` price. Without one the balance goes below zero and nobody pays. `cap` limits the bill, not the use: past it your customer goes on for free. To stop them, refuse in your own function.
::

## Good to know

- **Nobody is charged on their own.** There is no automatic top-up.
- **Credits stay where they are.** They can't be moved to another workspace or paid out. To give some to someone else, sell them as a [gift](/docs/build/growth/offers/gifts).
- **A refund takes the order's credits back**, in the same share as the money and as far as they are still there ([Credits after a refund](/docs/build/billing/subscriptions/orders#credits-after-a-refund)).
- **A balance that doesn't move after paying** means the webhook didn't arrive. `refresh()` reads it from the provider.
- **To sell pages rather than credits**, [name the unit](/docs/build/billing/catalog#name-the-unit-a-meter-counts) once, and every component says it.
- **Amounts you spend are above zero.** A negative amount is refused, so it can't be used to add credits.
- **To spend in a mutation**, pass `allowRefresh: false`. An action may look up a balance it doesn't know yet, and a mutation can't.
- **The provider can be down.** The balance is in your own deployment, so spending goes on.

## Test the page

```ts [test/app/credits.test.ts]
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { mockBackend } from 'nuxt-backend/test-utils'
import { afterEach, expect, test } from 'vitest'
import CreditsPage from '~/pages/credits.vue'

afterEach(() => mockBackend().reset())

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

- [Meter an AI action](/docs/build/ai/metered-actions): model calls that spend credits.
- [Show orders, invoices and usage](/docs/build/billing/subscriptions/orders): where the credits went.
- [`useCredits`](/docs/reference/api/composables#usecredits): every field and option.
- [Charge for a queued job](/docs/build/ai/jobs/credits): the same for jobs.
- [Billing API](/docs/reference/api/billing): every option of a spend.
