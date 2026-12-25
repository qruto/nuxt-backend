---
title: Introduction
description: "What nuxt-backend gives a Nuxt app, three ways to start, what you have on the first day, and how to tell whether it suits your app."
kind: landing
navigation:
  icon: i-lucide-info
---

`nuxt-backend` is the backend of an app that people sign in to, pay for and make things in. You add one [Nuxt](https://nuxt.com) module. Your app then has sign-in, workspaces, plans and credits, email, notifications and paid AI features, with the pages that go with them. You write your product.

It runs on [Convex](https://convex.dev), a live database with server functions, in your own account. You can try all of it on your machine without one.

## Three ways to start

::tabs

:::tabs-item{label="Agent" icon="i-lucide-bot"}
Paste this into Claude Code, Cursor, Codex or another coding agent that can run commands in your project. It needs no account:

```text
Install nuxt-backend, the backend for client apps on Nuxt and Convex, in this project:
run `npx -y skills@1.7.0 add https://nuxt-backend.dev --skill nuxt-backend -y`,
then follow .agents/skills/nuxt-backend/references/install.md.
```

:agent-prompt-links
:::

:::tabs-item{label="Template" icon="i-lucide-layout-template"}
For a new app:

```bash
npm create nuxt@latest my-app -- -t gh:qruto/nuxt-backend/templates/starter
cd my-app
npm run dev
```

The [Quickstart](/docs/start/quickstart) goes on from here, to a signed-in app in a few minutes.
:::

:::tabs-item{label="CLI" icon="i-lucide-terminal"}
For a Nuxt app that you already have:

```bash
npx nuxt module add nuxt-backend
```

[Installation](/docs/start/installation) says what it changes in your project.
:::

::

## Day one

Before you have an account anywhere, your app has:

- **Sign-in** at `/login`, with a passkey or a code. In development, the code prints in your terminal.
- **Settings** at `/settings`, `/profile` and `/security`: the workspace and its members, the profile, passkeys and devices.
- **An admin console** at `/admin`, for the people who run the app.
- **A check of it all,** in DevTools and from `npx nuxt-backend doctor`.

With a sandbox token from your billing provider you also sell: you write plans and credit packs in a file, and `/pricing` shows them.

## Is it for you

It is made for a Nuxt developer or a small team with a product to sell: a tool that turns photos into comic strips, a writing app paid with credits, a game with a premium plan.

| Use it when | Pick something else when |
|---|---|
| You build on Nuxt 4, and want sign-in, plans and credits working from the start | You need passwords or social sign-in |
| Your data can live in Convex | Your data has to live in Postgres, MySQL or another database |
| You sell plans, credits or paid AI features | You charge per seat |
| You want the pages too, and to restyle them | Your app is React or Next, or is on Nuxt 5 already |

[Principles](/docs/start/concepts/principles) gives the reason for each "no".

### Compared with other ways

| Way | What you get | What is left to you |
|---|---|---|
| **nuxt-backend** | Sign-in, workspaces, billing with credits, email, notifications, AI, the pages for them and a live database | Your product |
| **A Nuxt auth module and a payments SDK** | Sessions, passwords and social sign-in, and payments | The database, workspaces, webhooks, credits, email and the pages |
| **Supabase** | Postgres with auth, storage and live data | Billing, workspaces, most email and the pages |
| **Hosted sign-in, such as Clerk** | Sign-in, user management and organizations, with their UI | The database, credits, email. Your users live with the service |
| **[nuxt-convex-module](https://github.com/qruto/nuxt-convex-module) alone** | The same live database and queries in Nuxt | Everything that this package adds |

### What you commit to

- **Convex** is the one service you can't replace. Your data is in your own account there, and `npx convex export` gives you a copy of all of it.
- **Billing** goes through a merchant of record. It sells in its own name, handles the sales tax and keeps a share of each sale: 5% + 50¢ at Polar. Customers, subscriptions and invoices are records at the provider.
- **Email, AI, hosting and error reports** each have a service behind them, and most start free.

You need none of these accounts to start. Add each one when you turn on what it powers: [What powers each](/docs/reference/capabilities#what-powers-each) has the list, and says what works without an account.

### Replacing a provider

Your code never names a provider. It calls `useCredits` or `email.send`, so a change of provider is not a change in your app. Billing is the one where you can choose: [Polar, Stripe, Dodo or Creem](/docs/build/billing/providers). The other parts are each built on one service. Existing subscriptions and customers stay with the provider you leave.

## What it is not

- **Not a hosted service.** It runs in your Convex account and your Nuxt app. The data and the customers are yours.
- **Not a template to fork.** It is a dependency, and `npx nuxt-backend upgrade` brings the new version.
- **Not tied to a UI kit.** The pages come styled, and you can [change everything](/docs/build/ui/customize).
- **Not for service providers yet.** API keys and outgoing webhooks for your users wait for a later release ([Roadmap](/docs/start/roadmap)).

## Where to go next

::card-group
  :::card{icon="i-lucide-rocket" title="Quickstart" to="/docs/start/quickstart"}
  A signed-in app in a few minutes, then a credit bought and spent.
  :::

  :::card{icon="i-lucide-graduation-cap" title="Tutorial" to="/docs/start/tutorial"}
  Build Panels, a comic-strip maker, from the starter to production.
  :::

  :::card{icon="i-lucide-play" title="Try the demo" to="/docs/start/templates#try-the-demo"}
  Panels is live on this site. Sign in with a test address, with nothing to install.
  :::

  :::card{icon="i-lucide-network" title="How it works" to="/docs/start/concepts/how-it-works"}
  The two halves of the package, and how a request travels between them.
  :::

  :::card{icon="i-lucide-list-checks" title="Feature map" to="/docs/start/feature-map"}
  Every feature, with its status and its page.
  :::

  :::card{icon="i-lucide-hammer" title="Build" to="/docs/build"}
  Add each feature to your app: auth, billing, email, AI, data and the UI.
  :::
::

## Version and stability

<!-- generated:docs-line (pnpm docs:lookups, from website/shared/docs-version.ts) -->

These docs describe the `0.7.x` line.

<!-- /generated:docs-line -->

A patch release never changes the public API. A minor release can, after a deprecation, and the [Upgrade page](/docs/operate/releases/upgrade) has each change. [Stability](/docs/operate/releases/stability) says what is covered, and what is still experimental.
