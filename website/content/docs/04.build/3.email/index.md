---
title: "Email and notifications"
description: "How people hear from your app: sign-in codes and other emails that send themselves, emails of your own, replies, a contact form, notifications in the app and on the phone."
kind: landing
playground: /playground/notifications
navigation:
  title: Overview
  icon: i-lucide-compass
---

A new app already sends email: sign-in codes, a welcome, invitations. It also has an inbox where people see what happened while they were away. You add your own messages with one call:

```ts [backend/strips.ts]
await backend.email.send(ctx, {
  to: ctx.user.email,
  subject: 'Your strip is ready',
  text: 'Open it from your studio.',
})
```

There is nothing to set up to begin. In development, sign-in codes print in your terminal. When you want to send real email, add a [Resend](/docs/build/email/resend) key.

## What is sent for you

| Message | When | Change it |
|---|---|---|
| Sign-in and verification codes | Someone signs in or changes their address. | [Templates](/docs/build/email/templates) |
| Welcome | Once, right after sign-up. | [Templates](/docs/build/email/templates) |
| Workspace invitation | A member invites someone. | [Templates](/docs/build/email/templates) |
| Account notices | A new device, a new address, a planned deletion. | [Templates](/docs/build/email/templates) |
| Gifts, waitlist, reports | You use that feature. | [Templates](/docs/build/email/templates) |
| Notifications | Something happens that concerns a person. | [Notifications](/docs/build/email/notifications) |
| Receipts, renewals, failed payments | Your billing provider sends these, not the package. | [Customer emails](/docs/build/billing/events#who-emails-the-customer) |

## Where email goes

Only production sends to real people. Everywhere else, email goes to Resend's test addresses, so you can't write to a customer by accident:

| | `development` | `preview`, `sandbox` | `production` |
|---|---|---|---|
| Who gets email | Test addresses | Test addresses | Everyone |
| Where to read a sign-in code | Your terminal, or the [dev inbox](/docs/test/dev-inbox) | The dev inbox | The person's mailbox |

`BACKEND_ENVIRONMENT` decides which one a deployment is ([Environments](/docs/start/concepts/environments#backend_environment)).

## Send

::card-group
  :::card{icon="i-lucide-send" title="Send an email" to="/docs/build/email/sending"}
  Write to a person from your own functions.
  :::

  :::card{icon="i-lucide-layout-template" title="Change the emails" to="/docs/build/email/templates"}
  Your logo and colors, your words, and layouts of your own.
  :::

  :::card{icon="i-lucide-languages" title="Write in each reader's language" to="/docs/build/email/templates/languages"}
  One set of translations for pages and emails.
  :::

  :::card{icon="i-lucide-mail-check" title="Track delivery" to="/docs/build/email/delivery"}
  Show whether an email arrived, and act when one bounces.
  :::

  :::card{icon="i-lucide-inbox" title="Get email into inboxes" to="/docs/build/email/delivery/deliverability"}
  Your domain, its DNS records, and the checks before launch.
  :::

  :::card{icon="i-lucide-sliders-horizontal" title="Let people choose their emails" to="/docs/build/email/preferences"}
  Newsletters people join on purpose and leave with one click.
  :::
::

## Receive

::card-group
  :::card{icon="i-lucide-mail-open" title="Receive email" to="/docs/build/email/inbound"}
  Replies, a contact form, and one support inbox for your team.
  :::

  :::card{icon="i-lucide-mail" title="Resend" to="/docs/build/email/resend"}
  The account, the key, the domain, and what it costs.
  :::
::

## Notify

::card-group
  :::card{icon="i-lucide-bell" title="Show in-app notifications" to="/docs/build/email/notifications"}
  An inbox in your header that fills itself.
  :::

  :::card{icon="i-lucide-bell-plus" title="Notify people about your own events" to="/docs/build/email/notifications/custom-events"}
  In the app, by email and on the phone, from one line of code.
  :::

  :::card{icon="i-lucide-bell-ring" title="Send web push notifications" to="/docs/build/email/notifications/web-push"}
  Reach people while the app is closed.
  :::

  :::card{icon="i-lucide-smartphone" title="Make the app installable" to="/docs/build/email/notifications/installable"}
  An icon on the home screen. On iPhone, push needs it.
  :::
::

To decide which message to send when, see [Keep people engaged](/docs/build/growth/engage).

## What you get

This list is made from the code. Each name links to its reference.

::what-you-get{area="email"}
::

## Not included

- **Sending from the browser.** No public function takes a recipient. If one did, anyone could send mail from your domain to any address.
- **Writing to people a user names.** Apart from invitations and gifts, the app never emails someone without an account because a user asked it to.
- **Your billing provider's emails.** Receipts and payment reminders stay with the provider, so people get each of them once.
- **Legal advice.** [Follow email law](/docs/ship/compliance/email-law) lists the duties that come with marketing email.
