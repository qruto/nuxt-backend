---
title: Keep people engaged
description: "Help new people get their first result, write to them at the right moment, tell them what's new, and let them go cleanly when they want to."
kind: landing
navigation:
  title: Overview
  icon: i-lucide-megaphone
---

Some messages answer what a person did: a code, a receipt, a strip that is ready. Others you send on your own: a tip after a day, news about a release. This section is about the second kind, and about the first visit.

::card-group
  :::card{icon="i-lucide-sparkles" title="Guide people to their first result" to="/docs/build/growth/engage/activation"}
  A short welcome, then a checklist that ticks itself off.
  :::

  :::card{icon="i-lucide-list-ordered" title="Send lifecycle emails" to="/docs/build/growth/engage/lifecycle-emails"}
  Ready-made emails for the usual moments, or your own.
  :::

  :::card{icon="i-lucide-megaphone" title="Announce product news" to="/docs/build/growth/engage/announcements"}
  A notice in your app, and an email to those who want it.
  :::

  :::card{icon="i-lucide-door-open" title="Handle cancellations" to="/docs/build/growth/engage/cancel-flow"}
  One question, one offer, and a clean way out.
  :::
::

## Which message, when

| Moment | Message | Where |
|---|---|---|
| The first visit | [A welcome and a checklist](/docs/build/growth/engage/activation) | In the app |
| A day later, nothing made yet | [A tip](/docs/build/growth/engage/lifecycle-emails) | Email |
| The first result is ready | [An email](/docs/build/growth/engage/lifecycle-emails) and [a notification](/docs/build/email/notifications) | Email and in the app |
| Credits run low, or a trial ends | [A notice](/docs/build/growth/engage/lifecycle-emails) | Email |
| A release | [An announcement](/docs/build/growth/engage/announcements) | In the app, and email if they opted in |
| Someone cancels | [One question and one offer](/docs/build/growth/engage/cancel-flow) | In the app |
| 7 and 30 days after a plan ended | [A win-back](/docs/build/growth/engage/cancel-flow#win-people-back) | Email, if they opted in |

## The rules every marketing email follows

The ready-made emails and announcements keep these rules for you. If you send marketing in your own code, keep them yourself:

- **Ask first.** Only write to people who opted into the [topic](/docs/build/email/preferences). Keep a record of when they did.
- **Give a way out.** Every email has an unsubscribe link that works, the one-click header, and your postal address.
- **Keep offers out of other mail.** A sign-in code, an invitation or a receipt never has an offer in it. After a payment or a cancellation, only people who opted in get marketing.
- **Send less.** Set a weekly limit and quiet hours, and stop after six months without a click or a visit.
- **Never write for a user.** People can share your app with friends themselves. The app doesn't email someone who didn't ask.

[Follow email law](/docs/ship/compliance/email-law) names the laws behind these rules. It isn't legal advice. [Guardrails on growth features](/docs/start/concepts/principles#guardrails-on-growth-features) explains why they are our defaults.

## Not included

- **A contact list of our own.** Contacts and topics live at Resend, which handles unsubscribes too.
- **A copy of your billing provider's emails.** [Receipts, renewals and failed payments](/docs/build/billing/events#who-emails-the-customer) stay there.
- **A "best time to send".** Quiet hours keep mail out of the night. We know of no proof that guessing a perfect hour does more.
