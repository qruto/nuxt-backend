---
title: Notify people
description: "Show people what happened while they were away, in an inbox in your header. Tell them about events of your own with one entry: in the app, by email and on their phone."
kind: how-to
capability: notifications
navigation:
  title: In the app
  icon: i-pixelarticons-bell
---

People want to know when something happens that concerns them. Your app already records these events. The inbox shows them, live and in each person's language, with nothing to set up.

## Show the inbox

`<AppShell>` has it in its header. In a layout of your own, add one component:

```vue [app/components/AppHeader.vue]
<template>
  <header>
    <NotificationInbox />
  </header>
</template>
```

It is a bell with the number of unread notifications. The list opens on a click, newest first, and each entry links to the page it is about. Visitors who aren't signed in don't see it. Neither does an administrator who [visits an account](/docs/build/auth/admin#visit-an-account): an inbox belongs to one person.

For an inbox of your own:

```vue [app/components/MyInbox.vue]
<script setup lang="ts">
const { items, unreadCount, markRead, markAllRead, hasMore, loadMore } = useNotifications()
</script>

<template>
  <p>{{ unreadCount }} unread</p>
  <ul>
    <li v-for="item in items" :key="item.id">
      <NuxtLink v-if="item.link" :to="item.link" @click="markRead([item.id])">{{ item.title }}</NuxtLink>
      <span v-else>{{ item.title }}</span>
    </li>
  </ul>
  <button v-if="hasMore" @click="loadMore()">Older</button>
  <button v-if="unreadCount" @click="markAllRead()">Mark all as read</button>
</template>
```

`useNotificationInbox()`, from `#backend/headless`, also gives you the attributes for a button and a list that open and close, so you only write the look.

## What people hear about

People hear about these events without any code of yours:

| About | Examples | In the app | By email |
|---|---|---|---|
| Their account | A passkey added or removed, the authenticator app turned on or off, a new address, a sign-in from a new device. | Yes | Yes |
| Their workspaces | An invitation accepted, a role changed, a member removed. | Yes | No |
| Their plan and credits | A plan started or ended, a failed payment, credits running low. | Yes | No |
| Gifts and referrals | A gift claimed, a friend who joined. | Yes | No |
| Their email | An email to them bounced. | Yes | No |
| [Your own events](#notify-people-about-your-own-events) | What you decide. | Yes | You choose |

A workspace's billing news goes to the people who [manage its billing](/docs/build/billing/setup#who-may-buy-for-a-workspace). People don't hear about what they did themselves, except for changes to their account's security, where an unexpected one matters.

### The channel matrix

A notification can also arrive by email or as a [push notification](/docs/build/email/notifications/web-push). Three rules decide:

- **The kind must allow it.** News about plans, payments and gifts stays in the app, because your billing provider already emails people about them. Leave [its emails](/docs/build/billing/events#who-emails-the-customer) on: without them, nobody gets an email about a failed payment.
- **The person decides.** On their profile they turn each channel on or off, kind by kind.
- **Email and push can wait.** Both wait for the end of your [quiet hours](/docs/build/email/preferences#cap-how-often-people-hear-from-you), and email also counts toward your weekly limit. News about an account's security doesn't wait.

## Notify people about your own events

You record what happened and say who it is about. The package writes the notification, in the app, by email and on the person's phone, as far as they allow it.

### Record the event

Record it in the mutation that makes the change:

```ts [backend/shares.ts]
import { backendError } from 'nuxt-backend/server'
import { v } from 'convex/values'
import { backend, member } from './backend'

export const share = member.mutation({
  args: { stripId: v.id('strips'), memberId: v.string() },
  returns: v.null(),
  handler: async (ctx, { stripId, memberId }) => {
    const strip = await ctx.db.get('strips', stripId)
    if (strip?.workspaceId !== ctx.workspace.id) throw backendError('forbidden', { reason: 'other_workspace' })
    await backend.events.recordBackendEvent(ctx, {
      type: 'app.strip_shared',
      subjectId: memberId,
      entityId: ctx.workspace.id,
      targetId: stripId,
    })
    return null
  },
})
```

`subjectId` is the person who hears about it. [Record your own events](/docs/build/auth/admin/audit-log#record-your-own-events) explains the other fields.

::warning
Don't put names or other personal data in an event's `data`. Events are kept for a year. The notification looks names up when it is shown.
::

### Turn it into a notification

Say where the notification may go, and which page it opens:

```ts [backend/backend.ts]
export const backend = defineBackend({
  ...config,
  notifications: {
    notify: {
      'app.strip_shared': {
        channels: ['app', 'email', 'push'],
        link: event => `/strips/${event.targetId}`,
      },
    },
  },
})
```

`link` is a page of your app. An event without an entry here is only recorded, and nobody is told.

### Give it words

The key is the type without `app.`:

```ts [app/app.config.ts]
export default defineAppConfig({
  backend: {
    labels: {
      notifications: {
        strip_shared: {
          title: '{actor} shared a strip with you',
          body: 'Open it to read and comment.',
        },
      },
    },
  },
})
```

`{actor}` is the person who did it and `{workspace}` where it happened. In an email or a push, both names arrive with links and domains taken out, since people type them. A value you record in `data` can be used by its name. Without words, the notification says "New activity".

The same words are used in the app, in the email and on the phone. If your app has more than one language, write them in your i18n files instead, under `backend.notifications`, and [pass those files to your backend](/docs/build/email/templates#translate-the-emails).

### Give it an email of its own

All notification emails look the same: the words and a button. An email that shows the strip tells the person more. Write one with `email`:

```ts [backend/backend.ts]
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
// …
      'app.strip_shared': {
        channels: ['app', 'email', 'push'],
        link: event => `/strips/${event.targetId}`,
        email: async ({ event, words, link }, { ctx }) => {
          const strip = await ctx.runQuery(internal.strips.cover, { id: event.targetId as Id<'strips'> })
          if (!strip) return null
          return {
            subject: words.title,
            blocks: [
              { heading: words.title },
              { image: { src: strip.url, alt: strip.title, url: link } },
              { button: { label: 'Read it', url: link } },
            ],
          }
        },
      },
```

Here `strips.cover` is an internal query of yours. It runs when the email is sent, so the email shows the strip as it is then.

The first argument is the notification: the `event`, its `words` and `link`, and the names of the `actor` and the `workspace`. The second has `ctx`, to read your tables with, and what [every template](/docs/build/email/templates#change-one-email) gets: `t`, `brand` and `byDefault`.

- **The layout stays yours.** Build the body from [blocks](/docs/build/email/templates#write-an-email-of-your-own).
- **Show a comment as a quote:** `{ quote: { text: comment.text, by: actor } }`. It takes links out of what someone wrote, so nobody can send one from your domain.
- **Return `null` for no email**, for example when the strip was deleted. The notification in the app stays.
- **To change only a part**, start from the shared email: `return { ...await byDefault(notification), subject: 'A strip for you' }`.
- **If your function fails**, the shared email goes out instead, and the log says why.

The email always goes to the person the notification is for. For the look of all the others, [replace the shared template](/docs/build/email/templates#the-email-notifications-share).

### Send what people wait for at once

Email and push wait for the end of a person's quiet hours, and email counts toward your [weekly limit](/docs/build/email/preferences#cap-how-often-people-hear-from-you). That suits a shared strip, but not news a person is waiting for, such as an order that is ready. Mark such a kind as `transactional`:

```ts
'app.strip_printed': { channels: ['app', 'email', 'push'], transactional: true },
```

It goes out at once. The person can still turn it off. Use it only for things that can't wait until the morning.

### Forget them with what they point at

When you delete the thing a notification links to, delete the notifications too:

```ts [backend/strips.ts]
await ctx.db.delete('strips', id)
await backend.notifications.forget(ctx, { kind: 'app.strip_shared', target: id })
```

One call deletes up to 200 and returns `{ deleted, done }`. While `done` is `false`, call it again.

### Test an event

Share a strip as one member, and read the unread count of the other:

```ts [backend/shares.test.ts]
import { asUser, backendTest, seedWorkspace } from 'nuxt-backend/test'
import { expect, test } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'

const testApp = backendTest(schema, import.meta.glob('./**/*.ts'))

test('a shared strip reaches the inbox', async () => {
  const t = testApp()
  const workspace = await seedWorkspace(t)
  const author = await asUser(t, { workspace })
  const reader = await asUser(t, { workspace })
  const stripId = await author.mutation(api.strips.create, { title: 'Monday' })
  await author.mutation(api.shares.share, { stripId, memberId: reader.userId })
  expect(await reader.query(api.backend.getUnreadCount, {})).toMatchObject({ count: 1 })
})
```

On your dev deployment, the email goes to the [dev inbox](/docs/test/sandboxes#read-test-mail-in-the-dev-inbox) if the person has a test address.

## Change the words

The words are [labels](/docs/build/ui/customize/labels), under `notifications`:

```ts [app/app.config.ts]
export default defineAppConfig({
  backend: {
    labels: {
      notifications: {
        workspace: {
          member_role_changed: { title: 'You have a new role in {workspace}' },
        },
      },
    },
  },
})
```

If people pay for themselves in your app (`billTo: 'user'`), billing news uses `titleYours` and `bodyYours`, such as "Your plan is active". Change those instead.

## List only what your app sends

People find every kind in their email settings, except for features your app has never used, such as gifts. To shorten the list, name the kinds you want in it:

```ts [backend/backend.ts]
export const backend = defineBackend({
  ...config,
  notifications: {
    kinds: ['auth.passkey_added', 'auth.passkey_removed', 'auth.email_changed', 'auth.new_device', 'billing.credits_low'],
  },
})
```

This shortens the list of choices only. A kind you leave out still reaches the inbox if it happens. [Events](/docs/reference/backend/events) has every name.

## Good to know

- A notification that was read is deleted after 90 days, and an unread one after a year. All of them go with the account.
- An inbox belongs to a person, not to a workspace. Someone in two workspaces sees the news of both, each with its workspace's name.
- There is no daily summary. If one action of yours creates many events, record one for all of them.

## Test it

Open your dev app in two browsers, with two accounts in one workspace. Change the second person's role on `/settings`, and watch their bell.

## Related

- [Send web push notifications](/docs/build/email/notifications/web-push): reach people who closed the app.
- [Record and review activity](/docs/build/auth/admin/audit-log): the events behind the notifications.
- [`<NotificationInbox>`](/docs/reference/components/shell#notificationinbox): its props and slots.
- [Send lifecycle emails](/docs/build/growth/engage/lifecycle-emails#automations-of-your-own): start a series of emails from an event.
