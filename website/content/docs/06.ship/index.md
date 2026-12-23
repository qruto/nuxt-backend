---
title: "Ship to production"
description: "Take your app live with one command, check it before launch, know what protects it, and find out which laws reach it."
kind: landing
navigation:
  title: Overview
  icon: i-lucide-compass
---

Your app works on your machine. This tab takes it to real people. In most cases it is two commands:

```bash
npx nuxt-backend deploy         # sets up production
npx nuxt-backend doctor --prod  # says what is still missing
```

## The way to launch

1. **Open the accounts** you need: [Convex](/docs/build/data/convex) for the backend, a host such as [Vercel](/docs/ship/deploy/vercel), [Resend](/docs/build/email/resend) for email, and a [billing provider](/docs/build/billing/providers) if you sell something. Start two weeks early, because a billing provider looks at your business first.
2. **Deploy.** [One command](/docs/ship/deploy) sets up production. You can run it again whenever you have the next key.
3. **Check the law.** Put your [privacy notice and terms](/docs/ship/compliance/privacy) online, and look up [what else](/docs/ship/compliance) your app needs.
4. **Go through the [checklist](/docs/ship/checklist).** The command finds most problems. The list has the rest.
5. **Open the doors,** to everyone or [in groups](/docs/ship/checklist#launch-from-a-waitlist).

Afterwards, [Operate](/docs/operate) helps you run it: errors, backups, switches and new versions.

## Deploy

::card-group
  :::card{icon="i-lucide-rocket" title="Deploy to production" to="/docs/ship/deploy"}
  The command, the build command for your host, and which values live where.
  :::

  :::card{icon="i-simple-icons-vercel" title="Deploy to Vercel" to="/docs/ship/deploy/vercel"}
  Start from the template or your own project, and turn on what Vercel adds.
  :::

  :::card{icon="i-lucide-git-branch" title="Previews" to="/docs/ship/deploy/previews"}
  A backend of its own for every branch.
  :::

  :::card{icon="i-lucide-presentation" title="Demo and staging" to="/docs/ship/deploy/staging"}
  The real build, with test cards and test addresses.
  :::

  :::card{icon="i-lucide-server" title="Self-hosting and domains" to="/docs/ship/deploy/self-hosting"}
  Your own domain in front of the backend, or your own Convex server.
  :::

  :::card{icon="i-lucide-clipboard-check" title="Prepare for launch" to="/docs/ship/checklist"}
  What the command checks, and the list for the rest.
  :::
::

## Security

::card-group
  :::card{icon="i-lucide-shield-check" title="Security" to="/docs/ship/security"}
  What the package protects, what is yours, and how to report a problem.
  :::

  :::card{icon="i-lucide-badge-check" title="Guarantees" to="/docs/ship/security/guarantees"}
  Rules that always hold, each with the test that proves it.
  :::

  :::card{icon="i-lucide-user-round-check" title="Who can do what" to="/docs/ship/security/access"}
  Sign-in, sessions, roles, and how workspaces stay apart.
  :::

  :::card{icon="i-lucide-gauge" title="Rate limits" to="/docs/ship/security/rate-limits"}
  The limits you have, and how to change one or add your own.
  :::

  :::card{icon="i-lucide-webhook" title="Webhooks" to="/docs/ship/security/webhooks"}
  How an event is checked, and the log of what arrived.
  :::

  :::card{icon="i-lucide-rotate-ccw-key" title="Secrets" to="/docs/ship/security/secrets"}
  Where each one lives, and how to change it without an outage.
  :::
::

## Compliance

::card-group
  :::card{icon="i-lucide-scale" title="Compliance" to="/docs/ship/compliance"}
  Which laws reach your app, and who answers for what.
  :::

  :::card{icon="i-lucide-lock" title="Privacy" to="/docs/ship/compliance/privacy"}
  The legal pages, cookies, and what is stored about a person.
  :::

  :::card{icon="i-lucide-flag" title="Moderation" to="/docs/ship/compliance/moderation"}
  Reports, reasons and appeals, when people can post.
  :::

  :::card{icon="i-lucide-receipt" title="Subscriptions" to="/docs/ship/compliance/subscriptions"}
  Withdrawal, renewals and cancelling.
  :::
::

## What you get

Generated from the code. Each name links to its reference.

::what-you-get{area="ship"}
::
