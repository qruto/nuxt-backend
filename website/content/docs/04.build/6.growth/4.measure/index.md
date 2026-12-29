---
title: Measure growth
description: "See where people come from and where you lose them, from the waitlist to the first payment, and what you earn. Your own deployment counts it, without cookies and without another service."
kind: how-to
capability: analytics
api: /docs/reference/api/auth
source: src/convex/components/backend/funnel.ts
navigation:
  title: Measure
  icon: i-lucide-filter
---

To see where people come from and where you lose them, open **Analytics › Growth** in the admin console. There is nothing to set up: your deployment counts from the events it records anyway.

## The funnel

The view shows how many people reached each step:

| Step | Counted when |
|---|---|
| Waitlist | Someone proves their address on the [waitlist](/docs/build/growth/launch/waitlist). |
| Admitted | You let someone in. |
| Sign-up | An account is made. |
| Activation | The person first gets something useful (see below). |
| Trial | A trial starts. |
| Paid | The first order is paid. |

Everything a person does counts in the week they signed up. So a week's numbers say how many of the people who signed up then reached each step. Below them, you see how many still come back in the weeks after.

## Name your activation event

Only you know when your app becomes useful to someone. In Panels, it is the first published strip:

```ts [backend/backend.ts]
export const backend = defineBackend({
  ...config,
  events: { activation: 'app.strip_published' },
})
```

[Record that event](/docs/build/auth/admin/audit-log#record-your-own-events) where it happens. Until you name one, a person's first `app.` event counts.

It counts once per person, as `account.activated`. That also starts the [`reviewAsk` email](/docs/build/growth/engage/lifecycle-emails#the-ready-made-flows) a week later. What an administrator does on someone's account never counts.

## See where they came from

You can split each step by:

- the **invite** that let the person in;
- the **campaign** in their link: its [`utm_` tags](/docs/build/growth/offers#share-campaign-links);
- the **friend** who [referred](/docs/build/growth/offers/referrals) them;
- the **promotion** they bought with;
- their **answer** to the question below.

The first campaign counts, and only if the person signs up within a day. Nothing is stored on their device: the campaign stays in the address while they sign in.

## Ask how people found you

A link's tags don't show word of mouth, a podcast, or a tip from an AI assistant. So ask, once, right after sign-up:

```vue [app/pages/welcome.vue]
<script setup lang="ts">
definePageMeta({ auth: true })

// The page they were on their way to, or the one after sign-in.
const back = useReturnPath()
</script>

<template>
  <OnboardingFlow :steps="['profile', 'source', 'workspace']" @completed="navigateTo(back)">
    <template #source="{ next }">
      <HowDidYouHear
        :options="['friend', 'search', 'ai-assistant', 'social', 'podcast', 'other']"
        @answered="next"
      />
    </template>
  </OnboardingFlow>
</template>
```

People can skip it, and nobody is asked twice. "Other" opens a text field. For an option of your own, set the [label](/docs/build/ui/customize/labels) `source.options.<name>`, with the name in camel case.

## Read the numbers in code

```ts
const funnel = useQuery(api.backend.getAdminFunnel, { weeks: 4 })
```

Only administrators can call it. `weeks` goes from 1 to 26. You get a count per step, `breakdowns`, `cohorts` with the people who came back each week, and `otherAnswers`.

## Revenue

**Analytics › Revenue** in the admin console shows the money. It adds up your own records, so it is the same with every provider:

| It shows | What it means |
|---|---|
| Recurring revenue | What your paying plans bring each month. A yearly plan counts as a twelfth of its price |
| Revenue, net revenue | What was paid in the period, and the same without tax and refunds |
| New, renewed and churned | Subscriptions that started, went on and ended. The churn rate compares those that ended with those there at the start |
| Checkouts | How many were opened, and how many were paid |
| Usage | What people used of each meter |
| Save offers | How many the [cancel flow](/docs/build/growth/engage/cancel-flow) made, and how many were taken |

Pick 30, 90 or 365 days. Only orders in your catalog's main `currency` count. Your provider's dashboard may count in another way, so its numbers can differ. What your AI calls cost is in the [Costs tab](/docs/operate/monitoring#ai-cost-per-person).

In code, `getAdminRevenue` has the same numbers, with money in cents:

```ts
const revenue = await useAction(api.backend.getAdminRevenue)({ since: Date.now() - 30 * 24 * 60 * 60 * 1000 })
revenue.totals.monthlyRecurringRevenue
```

Only administrators can call it, and not while visiting someone's account. A period is at most 366 days.

## Good to know

- **Counting starts at sign-up,** or on the waitlist. Page views before that aren't counted. For those, use a web analytics service without cookies, such as [Vercel's](/docs/ship/deploy/vercel).
- **The numbers stay when an account is deleted.** Who it was is erased.
- **A week** starts on Monday, 00:00 UTC. A person came back in a week if your app recorded an event of theirs.
- **Each split shows 20 names,** the ones that brought the most people. The rest are "Everything else".
- **Revenue counts up to 7,500 records of one kind in a period,** the usage of all meters together. Past that it leaves out the rest, and says so with `capped: true`.
- **People without a campaign or an answer** are "Direct or unknown".
- If activation stays at zero, your code never records the event you named. [`doctor`](/docs/reference/cli/diagnostics#analytics-activation) tells you.

## Test it

```ts [backend/funnel.test.ts]
import { asUser, backendTest } from 'nuxt-backend/test'
import { expect, test } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'

const testApp = backendTest(schema, import.meta.glob('./**/*.ts'))

test('a published strip counts as activation', async () => {
  const t = testApp()
  const ada = await asUser(t)
  await ada.mutation(api.strips.publish, { title: 'First strip' })
  const admin = await asUser(t, { role: 'admin' })
  const funnel = await admin.query(api.backend.getAdminFunnel, { weeks: 1 })
  expect(funnel.activation).toBe(1)
})
```

`strips.publish` is your own function that records `app.strip_published`.

## Related

- [Show orders, invoices and usage](/docs/build/billing/subscriptions/orders): the same for one customer.
- [Guide people to their first result](/docs/build/growth/engage#guide-people-to-their-first-result): get more people to activation.
- [Share campaign links](/docs/build/growth/offers#share-campaign-links): links whose results you can see here.
- [Record and review activity](/docs/build/auth/admin/audit-log): the events behind the counts.
