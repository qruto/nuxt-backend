---
title: Build your app
description: "The seven groups you build a client app from: auth and accounts, billing, email and notifications, AI, data and files, growth, and the UI."
kind: landing
capability: tools
navigation:
  title: Overview
  icon: i-pixelarticons-compass
---

This tab covers the app itself: what people sign in to, pay for and create with. Each group below is one part of it. Each page in a group covers one job: the code, the page that shows it, which calls are refused, the limits and the test. The examples build Panels, a comic-strip maker, the same app the [tutorial](/docs/start/tutorial) builds end to end.

Every group says what the provider does natively and what the package adds on top. When a group needs a provider account, the provider's page is in that group. [What powers each](/docs/reference/capabilities#what-powers-each) lists every provider by capability.

## Where to start

1. **Sign people in.** [Auth setup](/docs/build/auth/setup) and [Sign users in](/docs/build/auth/sign-in) work with no options.
2. **Model your data.** [Your data](/docs/build/data/your-data), then [Scope tables to a workspace](/docs/build/data/your-data#scope-a-table-to-a-workspace).
3. **Charge for it.** [Set up billing](/docs/build/billing/setup), then plans or [credits](/docs/build/billing/credits).
4. **Make it yours.** The packaged pages work as installed; [restyle them](/docs/build/ui/customize) when they need your look.

## The groups

The [Feature map](/docs/reference/feature-map) lists every page of these groups with its status.

::card-group
  :::card{icon="i-pixelarticons-key" title="Auth, accounts and workspaces" to="/docs/build/auth"}
  Sign-in with codes and passkeys, protected pages and functions, roles, accounts with export, deletion and consents, workspaces with members and invitations, and an admin console.
  :::

  :::card{icon="i-pixelarticons-credit-card" title="Billing and credits" to="/docs/build/billing"}
  Plans, a free plan, prepaid credits, feature gates and quotas, declared as code, sold through hosted checkout and enforced on the server.
  :::

  :::card{icon="i-pixelarticons-mail" title="Email and notifications" to="/docs/build/email"}
  The emails sent for you, your own sends, branded and translated templates, delivery tracking, preferences, inbound mail, an in-app inbox and web push.
  :::

  :::card{icon="i-pixelarticons-sparkles" title="AI features" to="/docs/build/ai"}
  AI features paid for with credits: each call reserves its credits, runs any model through the AI gateway, and settles at what it cost. Queued jobs, chat and content safety.
  :::

  :::card{icon="i-pixelarticons-database" title="Data, files and jobs" to="/docs/build/data"}
  Your own tables beside the backend component: live queries, server rendering, typed refusals, search, counts, checked uploads, share links, retention and background work.
  :::

  :::card{icon="i-pixelarticons-trending-up" title="Grow your app" to="/docs/build/growth"}
  Launch phases and the waitlist, promotions, referrals and gifts, lifecycle email, the cancel flow, and a funnel from the waitlist to the first payment.
  :::

  :::card{icon="i-pixelarticons-app-windows" title="Pages and components" to="/docs/build/ui"}
  Packaged pages, the app shell, one gate and one notices region, styled defaults on tokens, headless composables, copy-in source and an accessibility contract.
  :::
::
