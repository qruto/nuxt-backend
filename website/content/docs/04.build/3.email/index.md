---
title: "Email and notifications"
description: "How people hear from your app: sign-in codes and other emails that send themselves, emails of your own, replies, a contact form, notifications in the app and on the phone."
kind: landing
playground: /playground/notifications
navigation:
  title: Overview
  icon: i-pixelarticons-compass
---

A new app comes with its first emails: sign-in codes, a welcome, invitations. It also has an inbox where people see what happened while they were away. You add your own messages with one call:

```ts [backend/strips.ts]
await backend.email.send(ctx, {
  to: ctx.user.email,
  subject: 'Your strip is ready',
  text: 'Open it from your studio.',
})
```

You don't need to set anything up to start: in development, sign-in codes print in your terminal. Every other email needs a [Resend](/docs/build/email/resend) key.

## What is sent for you

These messages go out without any code of yours. The last column links to the page that changes them:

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
| Where to read a sign-in code | Your terminal, or the [dev inbox](/docs/test/sandboxes#read-test-mail-in-the-dev-inbox) | The dev inbox | The person's mailbox |

`BACKEND_ENVIRONMENT` decides which one a deployment is ([Environments](/docs/start/concepts/environments#backend_environment)).

## Send

::card-group
  :::card{icon="i-pixelarticons-send" title="Send an email" to="/docs/build/email/sending"}
  Write to a person from your own functions.
  :::

  :::card{icon="i-pixelarticons-app-windows" title="Change the emails" to="/docs/build/email/templates"}
  Your logo and colors, your words, layouts of your own, and [each reader's language](/docs/build/email/templates#write-in-each-readers-language).
  :::

  :::card{icon="i-pixelarticons-mail-check" title="Track and improve delivery" to="/docs/build/email/delivery"}
  Show whether an email arrived, act when one bounces, and [reach the inbox](/docs/build/email/delivery#get-email-into-inboxes) with a domain of your own.
  :::

  :::card{icon="i-pixelarticons-sliders-horizontal" title="Let people choose their emails" to="/docs/build/email/preferences"}
  Newsletters people join on purpose and leave with one click.
  :::
::

## Receive

::card-group
  :::card{icon="i-pixelarticons-mail-open" title="Receive email" to="/docs/build/email/inbound"}
  Replies, a contact form, and one support inbox for your team.
  :::

  :::card{icon="i-simple-icons-resend" title="Resend" to="/docs/build/email/resend"}
  The account, the key, the domain, and what it costs.
  :::
::

## Notify

::card-group
  :::card{icon="i-pixelarticons-bell" title="Notify people" to="/docs/build/email/notifications"}
  An inbox in your header that fills itself, and [events of your own](/docs/build/email/notifications#notify-people-about-your-own-events).
  :::

  :::card{icon="i-pixelarticons-bell-ring" title="Send web push notifications" to="/docs/build/email/notifications/web-push"}
  Reach people while the app is closed, and make the app [installable](/docs/build/email/notifications/web-push#make-the-app-installable). On iPhone, push needs it.
  :::

::

To decide which message to send when, see [Keep people engaged](/docs/build/growth/engage).

## What you get

This list is made from the code. Each name links to its reference.

::what-you-get{area="email"}
::

## Not included

- **Sending from the browser.** No public function takes a recipient. If one did, anyone could send mail from your domain to any address.
- **Writing to someone a member names.** Apart from invitations and gifts, the app never emails a person without an account because a member asked it to.
- **Your billing provider's emails.** Receipts and payment reminders stay with the provider, so people get each of them once.
- **Legal advice.** [Follow email law](/docs/ship/compliance/email-law) lists the duties that come with marketing email.
