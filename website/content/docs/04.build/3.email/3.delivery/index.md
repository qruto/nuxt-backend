---
title: Track and improve delivery
description: "Show whether an email arrived, act when one bounces, and get your mail into inboxes: your own domain, the mailbox providers' rules, and the checks before launch."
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
| `isDelivered` | It arrived. |
| `isFailed` | It bounced, failed or was marked as spam. |
| `data` | All of it, with `errorMessage`, `complained`, `opened` and `clicked`. `null` for an email you may not see. |
| `error` | Why the status could not be read. |

Only the person the email went to and your app's administrators can read its status.

::note
Don't trust `opened`. Some mail apps load every image by themselves, so an email can count as opened when nobody read it. `clicked` is a better sign.
::

## Run your own code

The `email:event` hook runs for every event Resend reports. Look at `type` to pick the ones you care about:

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
- The hook also runs for the emails of a [broadcast](/docs/build/growth/engage/announcements). Those have no status to read with `useEmailStatus`.

Your app writes to the [activity trail](/docs/build/auth/admin/audit-log) when an email to one of your accounts bounces, or when Resend drops it because the address is on its list. After a bounce, the person also sees a notice in their [inbox](/docs/build/email/notifications).

An administrator can see each report that arrived, and [run one again](/docs/ship/security/webhooks#replay-a-delivery).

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
- A suppressed address is personal data. It is deleted with the person's account.

## Get email into inboxes

Mailboxes only accept email from senders that prove who they are. You do that with DNS records for your domain. Plan this a few weeks before launch, because a new domain also needs time to earn trust.

### Send from your own domain

1. In the Resend dashboard, add a subdomain such as `auth.panels.app` and pick its region.
2. Add the DNS records it shows you, and a DMARC record of your own: a TXT record on `_dmarc.panels.app` with `v=DMARC1; p=none; rua=mailto:dmarc@panels.app`.
3. Wait until Resend says the domain is verified.
4. Set the sender in `.env.local`, and push it to production:

```bash [.env.local]
EMAIL_FROM="Panels <hello@auth.panels.app>"
```

```bash
npx nuxt-backend env push --prod --yes
```

Real people get email only from a deployment that has all three: `EMAIL_API_KEY`, `EMAIL_FROM`, and `BACKEND_ENVIRONMENT=production`.

### Separate your senders

Use one subdomain for what people wait for, and another for what you would like them to read:

```bash [.env.local]
EMAIL_FROM="Panels <hello@auth.panels.app>"
EMAIL_MARKETING_FROM="Panels <news@news.panels.app>"
```

Verify both. Everything you send with a [topic](/docs/build/email/preferences) uses the second one.

Mailboxes judge each subdomain by itself, so a newsletter that annoys people doesn't hurt your sign-in codes. Don't send marketing from your main domain either: your team's own mail would suffer with it.

### Keep marketing from stopping sign-in

Two subdomains don't separate everything. Resend counts bounces and complaints for your whole account. If more than 4% of your emails bounce, or more than 0.08% are marked as spam, Resend may pause the account, and sign-in codes stop with it. To stay well below:

- Send marketing only to people who asked for it, through [topics](/docs/build/email/preferences).
- Keep the [sunset rule](/docs/build/email/preferences#sunset-inactive-readers) on. It stops writing to people who stopped reading.
- Run `npx nuxt-backend doctor --prod` after each campaign. Its `email-reputation` line shows both numbers.

### Check it before launch

```bash
npx nuxt-backend doctor --prod
```

| Line | What it checks |
|---|---|
| [`deployment-email-from`](/docs/reference/cli/diagnostics#deployment-email-from) | Production has a sender. |
| [`email-sender-domain`](/docs/reference/cli/diagnostics#email-sender-domain) | Its domain is verified. This needs a full-access key. |
| [`email-marketing-from`](/docs/reference/cli/diagnostics#email-marketing-from) | Marketing has a sender on another domain. |
| [`email-reputation`](/docs/reference/cli/diagnostics#email-reputation) | Bounces and complaints of the last 7 days. |
| [`email-quota`](/docs/reference/cli/diagnostics#email-quota) | How many emails your plan has left. A free plan stops for the day after 100. |
| [`email-region`](/docs/reference/cli/diagnostics#email-region) | The domain sends from the region in `EMAIL_REGION`. |

### Warm up a new domain

A new domain that sends thousands of emails on its first day looks like spam. Start with sign-in codes and the people who use your app most, and grow over two to four weeks. Write to your whole list last ([Resend's guide](https://resend.com/docs/knowledge-base/warming-up)).

### Tighten DMARC

DMARC tells mailboxes what to do with mail that pretends to come from you. Tighten it step by step:

1. Begin with `p=none`, which only sends you reports.
2. After a few weeks in which all your own mail passes, change it to `p=quarantine`, so that fakes go to spam.
3. Later, change it to `p=reject`.

`npx nuxt-backend email sync --prod --dry-run` prints where each sender stands ([Resend's guide](https://resend.com/docs/dashboard/domains/dmarc)).

### The mailbox providers' rules

Gmail, Yahoo and Outlook ask this of anyone who sends more than 5,000 emails a day ([Google's page](https://support.google.com/a/answer/14229414)). Follow it from the start:

| Rule | Who does it |
|---|---|
| SPF and DKIM records for the domain | You, with the records from Resend. |
| A DMARC record | You. `email sync` checks it. |
| One-click unsubscribe in marketing email, honored within two days | The package, at once, for every email with a topic. |
| Spam complaints under 0.1%, and never 0.3% | You, by writing only to people who want it. |

These are the mailboxes' rules, not the law. [Follow email law](/docs/ship/compliance/email-law) has that part.

### Send from a region

A domain sends from one region, which you pick when you add it: `us-east-1`, `eu-west-1`, `sa-east-1` or `ap-northeast-1`. Choose the one nearest your readers and write it in `EMAIL_REGION`. To change it, remove the domain and add it again.

::note
The region is only where mail leaves from. Resend keeps your account's data in the United States whichever you pick ([Data and compliance](/docs/build/email/resend#data-and-compliance)).
::

### Show your logo with BIMI

Some mailboxes can show your logo next to your name. You need a DMARC policy of `quarantine` or `reject`, a certificate for your logo that takes weeks to get, and one more DNS record. It is all DNS, with nothing to change in your app ([Resend's guide](https://resend.com/docs/dashboard/domains/bimi)).

### Emails that would not arrive

Without help, a person would ask for a sign-in code and wait for an email that never comes. So the package checks first, and says so on the page:

| The deployment | A code or an invitation to a real address |
|---|---|
| `development`, no key | The code prints in your terminal. The invitation is refused. |
| Any other, no key | Refused. |
| A key, but not production | Refused. Test addresses work. |
| Production without `EMAIL_FROM` | Refused. Test addresses work. |
| Production with `EMAIL_FROM` | Sent. |

The person reads "This app is in test mode and only emails test addresses", or "This app can't send email yet". Nothing is stored. Your log says which setting to change: look for [`email.undeliverable`](/docs/operate/troubleshooting#log-codes).

A [gift](/docs/build/growth/offers/gifts) is checked the same way, before its buyer pays.

## Related

- [Build your own sign-in page](/docs/build/auth/sign-in/custom-page): show the step for a dead address.
- [Webhooks](/docs/ship/security/webhooks): how a report is checked before it counts.
- [`useEmailStatus`](/docs/reference/api/composables#useemailstatus): the reference.
- [Resend](/docs/build/email/resend): the account, the records, and what it costs.
- [Let people choose their emails](/docs/build/email/preferences): consent and unsubscribe.
- [Follow email law](/docs/ship/compliance/email-law): what the law asks in the US and the EU.
- [Production checklist](/docs/ship#prepare-for-launch): everything else to check.
