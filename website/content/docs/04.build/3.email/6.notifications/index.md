---
title: Show in-app notifications
description: "An inbox in your header that tells people what happened while they were away: an invitation accepted, a new role, a gift, credits running low."
kind: how-to
capability: notifications
navigation:
  title: In-app notifications
  icon: i-lucide-bell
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

`useNotificationInbox()` goes one step further: it also gives you the attributes for a button and a list that open and close, so that only the look is yours.

## What people hear about

| About | Examples | In the app | By email |
|---|---|---|---|
| Their account | A passkey added or removed, a new address, a sign-in from a new device. | Yes | Yes |
| Their workspaces | An invitation accepted, a role changed, a member removed. | Yes | No |
| Their plan and credits | A plan started or ended, a failed payment, credits running low. | Yes | No |
| Gifts and referrals | A gift claimed, a friend who joined. | Yes | No |
| Their email | An email to them bounced. | Yes | No |
| [Your own events](/docs/build/email/notifications/custom-events) | What you decide. | Yes | You choose |

A workspace's billing news goes to its owners and admins. People don't hear about what they did themselves, except for changes to their account's security, where an unexpected one matters.

### The channel matrix

A notification can also arrive by email or as a [push notification](/docs/build/email/notifications/web-push). Three rules decide:

- **The kind must allow it.** News about plans, payments and gifts stays in the app, because your billing provider already emails people about them. Leave [its emails](/docs/build/billing/events#who-emails-the-customer) on: without them, nobody gets an email about a failed payment.
- **The person decides.** On their profile they turn each channel on or off, kind by kind.
- **Email and push can wait.** They follow your [weekly limit and quiet hours](/docs/build/email/preferences#cap-how-often-people-hear-from-you). News about an account's security doesn't wait.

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

- [Notify people about your own events](/docs/build/email/notifications/custom-events): add to the inbox.
- [Send web push notifications](/docs/build/email/notifications/web-push): reach people who closed the app.
- [Record and review activity](/docs/build/auth/admin/audit-log): the events behind the notifications.
- [`<NotificationInbox>`](/docs/reference/components/shell#notificationinbox): its props and slots.
