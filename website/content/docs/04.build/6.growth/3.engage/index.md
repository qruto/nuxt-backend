---
title: Keep people engaged
description: "Lead new people to their first result with a welcome and a checklist, write to them at the right moment, tell them what's new, and let them cancel in one step."
kind: how-to
capability: auth
playground: /playground/strips
navigation:
  title: Overview
  icon: i-pixelarticons-heart
---

Some messages answer what a person did: a code, a receipt, a strip that is ready. Others you send on your own: a tip after a day, news about a release. This section is about the second kind, and about [the first visit](#guide-people-to-their-first-result).

::card-group
  :::card{icon="i-pixelarticons-mail-multiple" title="Send lifecycle emails" to="/docs/build/growth/engage/lifecycle-emails"}
  Ready-made emails for the usual moments, or your own.
  :::

  :::card{icon="i-pixelarticons-megaphone" title="Announce product news" to="/docs/build/growth/engage/announcements"}
  A notice in your app, and an email to those who want it.
  :::

  :::card{icon="i-pixelarticons-logout" title="Handle cancellations" to="/docs/build/growth/engage/cancel-flow"}
  One question, one offer to stay, and the cancellation.
  :::
::

## Which message, when

The package has a message for each of these moments:

| Moment | Message | Where |
|---|---|---|
| The first visit | [A welcome and a checklist](#guide-people-to-their-first-result) | In the app |
| A day later, nothing made yet | [A tip](/docs/build/growth/engage/lifecycle-emails) | Email |
| The first result is ready | [An email](/docs/build/growth/engage/lifecycle-emails) and [a notification](/docs/build/email/notifications) | Email and in the app |
| Credits run low, or a trial is about to end | [A notice](/docs/build/growth/engage/lifecycle-emails) | Email |
| A release | [An announcement](/docs/build/growth/engage/announcements) | In the app, and email if they opted in |
| Someone cancels | [One question and one offer](/docs/build/growth/engage/cancel-flow) | In the app |
| 7 and 30 days after a plan ended | [A win-back](/docs/build/growth/engage/cancel-flow#win-people-back) | Email, if they opted in |

## Guide people to their first result

A new account is an empty app. Name three to seven small tasks that lead a new person to something useful. Each one ticks itself off when it happens:

```ts [backend/activation.ts]
import { defineActivation } from 'nuxt-backend/events'

export const activation = defineActivation([
  { key: 'photo', label: 'Upload a photo of yourself', done: 'app.photo_uploaded', to: '/studio/photos' },
  { key: 'strip', label: 'Draw your first strip', done: 'app.strip_drawn', to: '/studio/new' },
  { key: 'publish', label: 'Publish a strip', done: 'app.strip_published', to: '/studio' },
  { key: 'invite', label: 'Invite a co-author', done: 'workspace.member_invited', to: '/settings' },
])
```

Pass the list to your backend:

```ts [backend/backend.ts]
import { activation } from './activation'

export const backend = defineBackend({
  ...config,
  events: { checklist: activation, activation: 'app.strip_published' },
})
```

Then put the checklist on the page people start from:

```vue [app/pages/studio/index.vue]
<script setup lang="ts">
definePageMeta({ auth: true })
</script>

<template>
  <ActivationChecklist />
</template>
```

People see "2 of 4 done", a link for each open task, and a button to dismiss the list. When everything is done, it says so once and goes away.

### Write the tasks

| Key | What it does |
|---|---|
| `key` | The task's name in code. |
| `label` | What people read. For [other languages](/docs/build/ui/customize/labels), give a label key such as `activation.photo`. |
| `done` | The event that completes it: [one you record](/docs/build/auth/admin/audit-log#record-your-own-events), or [one of the package's](/docs/reference/backend/events#backend-events). |
| `to` | Where the link goes: a page of your app, or an `https:` address. |
| `scope` | `'workspace'` counts the event for everyone in the workspace. Without it, each person does the task themselves. |

Make the first task one that takes a minute, and the last one the moment your app becomes useful. Keep the list short: with each extra task, fewer people finish.

A click never completes a task. Only an event that your server recorded does. Check the spelling of your own events: the package checks only the names of its own, and a task with a misspelled event stays open.

The second `activation`, under `events`, names the event that counts as [activated in the funnel](/docs/build/growth/measure#name-your-activation-event).

#### Build your own list

`useActivation()` gives you `tasks` (each with `done`), `progress`, `isComplete`, `isDismissed`, `readOnly` and `dismiss()`. Or keep `<ActivationChecklist>` and fill its slots `task` and `congratulations`.

### Welcome new people

After the first sign-in, a new person comes to `/welcome`. It asks four things, one at a time:

1. `profile`: their name and picture. The sign-in form only asks for an address.
2. `workspace`: a name for their workspace. Or they accept an invitation that waits for them.
3. `teammates`: whom to [invite](/docs/build/auth/workspaces#invite-people).
4. `plan`: which plan they want, if you sell any. They can skip it.

To choose the steps or add your own, put a page of yours at the same address:

```vue [app/pages/welcome.vue]
<script setup lang="ts">
definePageMeta({ auth: true })

// The page they were on their way to, or the one after sign-in.
const back = useReturnPath()
</script>

<template>
  <OnboardingFlow :steps="['profile', 'genre']" @completed="navigateTo(back)">
    <template #genre="{ next, skip }">
      <button @click="next()">I write comedies</button>
      <button @click="skip()">Skip</button>
    </template>
  </OnboardingFlow>
</template>
```

A step of yours is a slot with the same name. A slot named like one of the four steps above replaces that step. For full control, use `useOnboarding()`.

People see the welcome once, on the first day of their account. They can leave it at any time, and once they finish or skip it, it doesn't come back.

If you require a [consent](/docs/build/auth/accounts/consents), that comes first. Someone who is accepting an invitation isn't interrupted. To turn the page off, set `backend.pages.welcome` to `false`.

### Test the checklist

```ts [backend/activation.test.ts]
import { asUser, backendTest } from 'nuxt-backend/test'
import { expect, test } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'

const testApp = backendTest(schema, import.meta.glob('./**/*.ts'))

test('publishing a strip ticks the task', async () => {
  const ada = await asUser(testApp())
  await ada.mutation(api.strips.publish, { title: 'First strip' })
  const checklist = await ada.query(api.backend.getActivation, {})
  expect(checklist?.tasks.find(task => task.key === 'publish')?.done).toBe(true)
})
```

`strips.publish` is your own function that records `app.strip_published`.

## The rules every marketing email follows

The ready-made emails and announcements keep these rules for you. If you send marketing in your own code, keep them yourself:

- **Ask first.** Only write to people who opted into the [topic](/docs/build/email/preferences). Keep a record of when they did.
- **Let people unsubscribe.** Every email has an unsubscribe link that works, the one-click header, and your postal address.
- **Keep offers out of other mail.** A sign-in code, an invitation or a receipt never has an offer in it. After a payment or a cancellation, only people who opted in get marketing.
- **Send less.** Set a weekly limit and quiet hours, and stop after six months without a click or a visit.
- **Never write to someone's friends for them.** People can share your app with friends themselves. The app doesn't email someone who didn't ask.

[Follow email law](/docs/ship/compliance/email-law) names the laws behind these rules. It isn't legal advice. [Guardrails on growth features](/docs/start/concepts/principles#guardrails-on-growth-features) explains why they are the defaults.

## Good to know

- The checklist is the same for everyone. Pick tasks that everyone does.
- It looks back one year, as long as the [activity trail](/docs/build/auth/admin/audit-log) keeps events.
- What an administrator does while [visiting an account](/docs/build/auth/admin#visit-an-account) ticks nothing off.
- Fewer than three tasks, more than seven, or two with the same key stop the deploy with a message.
- The [tip after a day](/docs/build/growth/engage/lifecycle-emails#tell-it-what-happened) is an email of its own. It doesn't read this list.
- People can even get a first result [before they sign up](/docs/build/ai/jobs/priority#guests).

## Not included

The package leaves these out:

- **A contact list in the package.** Contacts and topics are at Resend, which handles unsubscribes too.
- **A copy of your billing provider's emails.** The provider sends [receipts, renewals and failed payments](/docs/build/billing/events#who-emails-the-customer).
- **A "best time to send".** Quiet hours keep mail out of the night. We know of no proof that guessing a perfect hour does more.

## Related

- [Measure growth](/docs/build/growth/measure): how many people get to their first result.
- [Send lifecycle emails](/docs/build/growth/engage/lifecycle-emails): a nudge for those who don't.
- [Record and review activity](/docs/build/auth/admin/audit-log): record the events your tasks wait for.
- [Replace a page](/docs/build/ui/customize/parts#replace-a-page): how a page of yours replaces the welcome.
