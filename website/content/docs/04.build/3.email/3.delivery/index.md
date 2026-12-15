---
title: Track delivery
description: "Show whether an email arrived, run your own code when one bounces, and help people whose address no longer gets your mail."
kind: how-to
capability: email
api: /docs/reference/api/composables#useemailstatus
navigation:
  icon: i-lucide-mail-check
---

Resend tells your app what happened to each email: it arrived, it bounced, or someone marked it as spam. A page can show that live, and your code can act on it.

## Connect Resend

Resend sends its reports to your deployment, at `/email/events`. One command sets this up:

```bash
npx nuxt-backend email sync
```

It adds the webhook at Resend and stores its secret, `EMAIL_WEBHOOK_SECRET`, on your deployment. Until then every report is refused, and a status stays at `sent`. You can also [set it up by hand](/docs/build/email/resend#link-it).

This works in development too, with Resend's test addresses: `delivered@resend.dev` arrives, `bounced@resend.dev` bounces, and `complained@resend.dev` marks your email as spam. Resend can't reach a deployment that runs on your own machine, so there you need a tunnel.

## Show the status on a page

Give `useEmailStatus` the id that `send` returned:

```vue [app/pages/studio.vue]
<script setup lang="ts">
import { api } from '#backend/api'

const emailMe = useMutation(api.strips.emailMe)
const emailId = ref<string | null>(null)
const { status, isDelivered, isFailed } = useEmailStatus(emailId)

async function send() {
  emailId.value = await emailMe({ title: 'The lighthouse' })
}
</script>

<template>
  <button @click="send">Email it to me</button>
  <p v-if="isDelivered" role="status">It is in your inbox.</p>
  <p v-else-if="isFailed" role="alert">That email did not arrive.</p>
  <p v-else-if="status" role="status">On its way…</p>
</template>
```

[Send an email](/docs/build/email/sending) has the `emailMe` function. The composable waits while the id is empty, and then follows the email live.

| Returns | What it is |
|---|---|
| `status` | `waiting`, `queued`, `sent`, `delivered`, `delivery_delayed`, `bounced`, `failed` or `cancelled`. |
| `isDelivered`, `isFailed` | It arrived; or it bounced, failed or was marked as spam. |
| `data` | All of it, with `errorMessage`, `complained`, `opened` and `clicked`. `null` for an email you may not see. |
| `error` | Why the status could not be read. |

Only the person the email went to can read its status, and an administrator.

::note
Don't trust `opened`. Some mail apps load every image by themselves, so an email counts as opened that nobody read. `clicked` is a better sign.
::

## Run your own code

The `email:event` hook hears of every event Resend reports. Look at `type` to pick the ones you care about:

```ts [backend/backend.ts]
export const backend = defineBackend({
  ...config,
  hooks: {
    'email:event': async (_ctx, event) => {
      if (event.type === 'email.bounced') {
        console.warn('An email bounced', event.data.email_id, event.data.bounce?.type)
      }
    },
  },
})
```

[Events](/docs/reference/backend/events#email-events) lists the types. Four things to know:

- If your function throws, Resend sends the event again later, so it can run twice for one event. `event.id` is the same each time.
- A type that Resend adds later arrives too, so ignore the ones you don't know.
- Events can arrive in another order than they happened: `clicked` before `delivered`, for example.
- The hook also hears of the emails of a [broadcast](/docs/build/growth/engage/announcements). Those have no status to read with `useEmailStatus`.

When an email to one of your accounts bounces, or Resend drops it because the address is on its list, the [activity trail](/docs/build/auth/admin/audit-log) gets a row. After a bounce, the person also sees a notice in their [inbox](/docs/build/email/notifications).

An administrator can see each report that arrived, and [run one again](/docs/operate/replay).

## Addresses that stopped

When an address bounces for good, or its owner marks your email as spam, Resend puts it on a list and drops every later email to it. That includes sign-in codes. People would wait for a code that never comes.

So your deployment keeps a copy of that list and reads it before it sends a code. A person with such an address sees a step that says so and asks for another address. The words are the same whether or not the address has an account, so nobody can find out who uses your app.

### Let an address get mail again

An administrator opens **Suppressions** in the [admin console](/docs/build/auth/admin) and lifts the address. Do it when the cause is gone, such as a mailbox that works again.

::warning
If the reason is a complaint, the person told their mailbox they don't want your mail. Lift it only when they ask you to.
::

In code, `listAdminSuppressions` pages through the list and `liftSuppression` takes one address off it. Both are for administrators. Lifting asks for a recent sign-in, needs a full-access `EMAIL_API_KEY`, and works on `development` and `production` only.

Good to know:

- The copy follows Resend by a few seconds, so one code can still get lost right after a bounce.
- Only codes are stopped early. An invitation or an email of yours to such an address goes to Resend, which drops it and reports `email.suppressed`.
- A suppressed address is personal data. It goes when the person's account is deleted.

## Related

- [Get email into inboxes](/docs/build/email/delivery/deliverability): keep bounces and complaints low.
- [Build your own sign-in page](/docs/build/auth/sign-in/custom-page): show the step for a dead address.
- [Webhooks](/docs/ship/security/webhooks): how a report is checked before it counts.
- [`useEmailStatus`](/docs/reference/api/composables#useemailstatus): the reference.
