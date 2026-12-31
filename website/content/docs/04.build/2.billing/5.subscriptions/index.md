---
title: Manage subscriptions
description: "People see and change their plan on /settings: upgrade, switch to yearly, cancel, pause. Use the ready-made section, or build your own page with useBilling."
kind: how-to
capability: billing
api: /docs/reference/nuxt/composables#usebilling
source: src/runtime/billing/composables/use-billing.ts
navigation:
  title: Manage
  icon: i-pixelarticons-credit-card
---

Your app already has a billing section on `/settings`. It shows the plan, and lets the workspace's owner and admins change, pause or cancel it. To put it on a page of yours:

```vue [app/pages/studio/plan.vue]
<template>
  <WorkspaceSettings :sections="['billing']" />
</template>
```

To build your own, `useBilling()` has the plan and every action:

```vue [app/pages/studio/plan.vue]
<script setup lang="ts">
const { plan, isFree, isTrialing, cancelAtPeriodEnd, canManage, cancel, uncancel, error } = useBilling()
const { errorMessage } = useLabels('settings')
</script>

<template>
  <p>You are on {{ plan }}<span v-if="isTrialing">, on trial</span>.</p>
  <template v-if="canManage && !isFree">
    <button v-if="cancelAtPeriodEnd" type="button" @click="uncancel()">
      Keep my plan
    </button>
    <button v-else type="button" @click="cancel()">
      Cancel my plan
    </button>
  </template>
  <p v-if="error" role="alert">
    {{ errorMessage(error) }}
  </p>
</template>
```

A subscription starts with a [checkout](/docs/build/billing/subscriptions/checkout). Only the owner and the admins of a workspace can change it ([Who may buy](/docs/build/billing/setup#who-may-buy-for-a-workspace)).

## The billing section of /settings

It says where the plan stands, and offers what makes sense now:

| What it shows | Says | Main button |
|---|---|---|
| Gifted (`gifted`) | When the gift ends | Keep this plan |
| Bought for life (`owned`) | Since when it is theirs. If a subscription to it still runs, when that ends | Manage billing |
| Payment failed (`past_due`) | That the card was refused | Update payment method |
| Paused (`paused`) | When it resumes, if a date is set | Resume plan |
| Set to cancel (`canceling`) | When the plan ends | Keep plan |
| Pause scheduled (`pausing`) | When it pauses, and when it resumes | Cancel the pause |
| Plan change scheduled (`changing`) | Which plan comes, and when | Cancel the change |
| Trial (`trialing`) | When the trial ends | Cancel plan |
| Active (`active`) | When it renews | Change, pause or cancel |

The first line that fits is shown, from top to bottom. Below it are the packs the workspace [owns for good](/docs/build/billing/subscriptions/one-time), past payments, invoices and [usage](/docs/build/billing/subscriptions/orders). Other members see the same without the buttons, and a note on who can change the plan.

### Cancelling takes one step

"Cancel plan" says what ends and when, with one button to confirm. There is no question and no offer in the way, because many countries want leaving to take no more effort than joining. The plan runs until the end of the period already paid for.

Most providers keep a cancellation's reason (`too_expensive`, `missing_features`, `switched_service`, `unused`, `customer_service`, `low_quality`, `too_complex`, `other`) and a comment. To ask for them, pass them along: `cancel({ reason: 'unused', comment })`. Keep both optional.

[Handle cancellations](/docs/build/growth/engage/cancel-flow) shows how to ask, and how to offer something first.

### A switch says what it does first

Changing a plan costs money, so the section says what will happen and waits for a yes:

| The switch | When | What is paid |
|---|---|---|
| To a plan that costs more, or from monthly to yearly | Now | The difference for this period, now |
| To a plan that costs less | When the paid period ends | The new price from then on |
| From yearly to monthly | When the paid year ends, or when the trial does | The new price from then on |
| During a trial, to a plan with a trial | Now | Nothing until the trial ends |
| During a trial, to a plan without one | Now | The first period, now |
| From a gifted plan | At checkout | The new plan. The rest of the gift is lost |

The price shown is always in the currency the person already pays in. Creem changes no plan [during a trial or with a discount](/docs/build/billing/providers/creem#what-differs).

### What the plan includes

The section lists the features and credits of the plan. `useFeatures().benefits` has the same list for a page of yours. Each entry has a `kind`: `feature` for a [feature](/docs/build/billing/subscriptions/feature-gating) of your catalog, or `credits`.

Only your catalog counts. Something you add in the provider's dashboard, such as a license key, stays between the provider and the customer.

## Read the subscription

`useBilling()` is live, so your page changes as soon as a payment arrives:

| Field | What it says |
|---|---|
| `plan` | The plan's name in your catalog, such as `'studio'`. On the free plan, its name too |
| `isSubscribed`, `isFree` | On a paid plan, or on the free one |
| `isTrialing`, `trialEnd` | On trial, and until when |
| `canTrial` | A plan's trial would start at checkout: they haven't had one yet |
| `isPastDue` | The last payment failed |
| `isPaused`, `resumesAt` | Paused, and until when |
| `cancelAtPeriodEnd` | Set to end |
| `former` | A paid plan still at [the provider you billed with before](/docs/build/billing/providers#change-provider-later): `{ provider, plan, endsAt }` |
| `pendingChange` | A change that waits: `{ plan, interval, appliesAt }` |
| `canManage` | This person may change the plan |
| `canPause` | The provider can pause |
| `owned`, `owns({ pack })` | What they [bought for good](/docs/build/billing/subscriptions/one-time), and whether one pack or plan is theirs |

A visitor who isn't signed in has no plan: `plan` is `null`. `subscription` has the rest, and is `null` on the free plan ([`useBilling`](/docs/reference/nuxt/composables#usebilling)).

## Change the plan

`changePlan` moves someone to another plan, or to another period of the same plan:

```ts
const { changePlan, cancelPlanChange } = useBilling()

await changePlan({ plan: 'studio', interval: 'year' })
await cancelPlanChange() // take back a change that waits for the period's end
```

A change that happens at once also settles the difference at once. Someone who moves up keeps the credits they have left and gets [the difference for the time that is left](/docs/build/billing/credits#when-credits-arrive-and-expire).

Two changes wait for the end of the paid period: to a cheaper price, and from yearly to monthly. Until then people keep the plan they paid for, and its credits, and `cancelPlanChange()` takes the change back.

One more change waits: from a plan your catalog no longer names, billed in a currency your catalog doesn't use. Your app can't tell if the new price is cheaper there.

In a trial nothing is paid yet, so a cheaper price starts at once there. A change from yearly to monthly waits for the trial's end.

This is the same with every provider. Creem can't keep a change for later, so [your backend keeps it](/docs/build/billing/providers/creem#good-to-know) there.

Say what will happen before you call it. `useWorkspaceBilling()`, from `#backend/headless`, is the ready-made section without its markup, confirmation included:

```vue [app/components/ChangePlan.vue]
<script setup lang="ts">
import { useWorkspaceBilling } from '#backend/headless'

const { change } = useWorkspaceBilling()
</script>

<template>
  <button v-for="target in change.targets.value" :key="`${target.plan} ${target.interval}`" type="button" @click="change.open(target)">
    {{ target.name }} · {{ target.price }}
  </button>
  <div v-if="change.target.value" role="group" :aria-label="change.title.value">
    <p>{{ change.when.value }}</p>
    <button type="button" :aria-disabled="change.isPending.value || undefined" @click="change.confirm()">
      Confirm
    </button>
    <button type="button" @click="change.close()">
      Not now
    </button>
  </div>
</template>
```

`change.targets` has every price this person can switch to. `change.when` says what the switch does, in their language. To write your own words, call `changeOf({ plan, interval, amount, currency })` with a price from `usePricing()`. Add the price's `trial` too, or a trial that would end reads as one that goes on. It returns the facts: whether the change applies now, and whether something is paid now.

## Cancel and keep

A cancellation waits for the end of the paid period, unless you say otherwise:

```ts
const { cancel, uncancel } = useBilling()

await cancel() // at the end of the paid period
await uncancel() // changed their mind
await cancel({ atPeriodEnd: false }) // right now, without a refund
```

After a paid plan ends, the workspace goes back to the [free plan](/docs/build/billing/catalog#the-free-plan), if you have one. People can also cancel in the provider's own portal, whatever your app does.

In the EU, people may have fourteen days to withdraw and get their money back. Turn the withdrawal button on with `lifecycle: { withdrawal: true }`, and the section shows it while it applies ([Follow subscription law](/docs/ship/compliance/subscriptions)).

## Pause and resume

Someone who needs a break can pause instead of cancelling:

```ts
const { canPause, pause, resume } = useBilling()

await pause({ resumesAt: new Date('2027-03-01') })
await resume() // now, and it charges a new period
```

A pause starts when the paid period ends, so nothing paid for is lost. Features stop then, and no money is taken. Resuming starts a new period on the card on file, without a new checkout. Before the pause has started, `resume()` takes it back and charges nothing.

What you can do depends on the provider. Polar and Dodo pause until a date. Creem pauses until someone resumes, so leave `resumesAt` out. Stripe can't pause.

`canPause` is `true` where a pause with a date works, and the ready-made button shows only then.

## When a payment fails

The provider tries the card again for some weeks. Meanwhile:

- `isPastDue` is `true`, and the settings page asks for a new card.
- Everyone who can pay sees a [notice](/docs/build/ui/app-shell#notices) on every page.
- The provider emails the person who pays, if [its emails are on](/docs/build/billing/events#who-emails-the-customer). Your app doesn't.
- The plan keeps its features, but gives no new monthly credits until the payment succeeds.

If every try fails, the plan ends and the workspace goes back to the free plan.

## Trials

A trial is set in the [catalog](/docs/build/billing/catalog#declare). The provider takes the card at checkout and charges it when the trial ends. Each person gets one, however many workspaces they own.

It counts once it has started, even when they cancel before the first payment. A declined card doesn't use it up.

A checkout with a trial can be paid for an hour, and holds the trial meanwhile. On Creem, which sets no end, it holds it for a day. If someone still finishes two such checkouts, the second subscription is canceled as soon as it starts, with nothing charged. A trial you give in the provider's dashboard is left alone.

The pricing page offers the trial only to visitors and to people who can still have one. On a page of yours, show it while `useBilling().canTrial` is `true`. For a longer trial for a partner, see [a different trial or discount](/docs/build/billing/subscriptions/checkout#a-different-trial-or-discount-from-the-server).

## From server code

`backend.billing` has the same actions for your own functions: `changePlan`, `cancelSubscription`, `uncancelSubscription`, `cancelPendingChange`, `pauseSubscription` and `resumeSubscription`. They check the caller in the same way ([Billing API](/docs/reference/api/billing)). There, `changePlan(ctx, { plan, atPeriodEnd: true })` keeps a dearer plan for the period's end too. A page can't ask for that.

## Good to know

- **Each action can be refused.** It throws, and the reason is also in `error`. The [codes](/docs/reference/backend/errors#invalid_input) are:
  - `invalid_input` for a change that makes no sense, such as cancelling twice or moving to a retired plan.
  - `forbidden` for someone who may not change the plan.
  - `not_ready` with `payment_declined` for a change whose payment the bank declined. The plan stays as it was.
  - `unavailable` while [purchases are paused](/docs/operate/flags#kill-switches), or when the provider can't do it.
- **Moving to the free plan** is a cancellation, not a change of plan.
- **With several plans at once** (`multipleSubscriptions: true`), pass `subscriptionId` to each action of your own markup. The ids are on `subscriptions`. The packaged components pass the id of the plan they show.
- **Every change is recorded** on the [activity trail](/docs/build/billing/events#on-the-activity-trail).

## Test it

This test gives the settings a failed payment, and checks that they show it:

```ts [test/app/plan-state.test.ts]
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { mockBackend } from 'nuxt-backend/test-utils'
import { afterEach, expect, test } from 'vitest'
import { WorkspaceSettings } from '#components'

afterEach(() => mockBackend().reset())

test('a failed payment asks for a new card', async () => {
  mockBackend({
    queries: {
      'backend:getPricing': {
        plans: [{ key: 'creator', name: 'Creator', description: null, retired: false, features: [], featureKeys: [], prices: { month: { productId: 'prod_creator', amount: 900, currency: 'eur', monthly: 900 } } }],
        packs: [],
      },
      'backend:getBilling': { canManage: true, subscription: { id: 'sub_1', plan: 'creator', interval: 'month', status: 'past_due', cancelAtPeriodEnd: false } },
    },
  })
  const settings = await mountSuspended(WorkspaceSettings, { props: { sections: ['billing'] } })
  expect(settings.find('[data-state="past_due"]').exists()).toBe(true)
})
```

In your provider's test mode, subscribe with the test card, then cancel, pause and resume from `/settings`.

## Related

- [Open checkout and the portal](/docs/build/billing/subscriptions/checkout): how a subscription starts.
- [Handle cancellations and win people back](/docs/build/growth/engage/cancel-flow): ask why, and offer a pause or a cheaper plan.
- [Follow subscription law](/docs/ship/compliance/subscriptions): reminders, consent and withdrawal.
- [`useBilling`](/docs/reference/nuxt/composables#usebilling): every field and option.
