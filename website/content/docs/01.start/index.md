---
title: Introduction
description: "What nuxt-backend gives a Nuxt app, three ways to start, what you have on the first day, and how to tell whether it suits your app."
kind: landing
navigation:
  icon: i-pixelarticons-circle-info
---

`nuxt-backend` is the backend of an app that people sign in to, pay for and make things in. You add one [Nuxt](https://nuxt.com) module. Your app then has sign-in, workspaces, plans and credits, email, notifications and paid AI features, with the pages that go with them. You write your product.

It runs on [Convex](https://convex.dev), a live database with server functions, in your own account. You can try all of it on your machine without one.

## Three ways to start

Pick the one that fits where you are. Each gives your app the same package:

::tabs

:::tabs-item{label="Agent" icon="i-pixelarticons-robot"}
Paste this into Claude Code, Cursor, Codex or another coding agent that can run commands in your project. It needs no account, and asks before it signs in to Convex or touches an account of yours:

```text
Install nuxt-backend, the backend for client apps on Nuxt and Convex, in this project:
run `npx -y skills@1.7.0 add https://nuxt-backend.dev --skill nuxt-backend -y`,
then follow .agents/skills/nuxt-backend/references/install.md.
```

:agent-prompt-links
:::

:::tabs-item{label="Template" icon="i-pixelarticons-app-windows"}
For a new app:

```bash
npm create nuxt@latest my-app -- -t gh:qruto/nuxt-backend/templates/starter
cd my-app
npx nuxt-backend dev --anonymous
```

The [Quickstart](/docs/start/quickstart) starts with these commands and ends with an app that sells credits.
:::

:::tabs-item{label="CLI" icon="i-pixelarticons-terminal"}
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
- **A check of your setup**, in DevTools and from `npx nuxt-backend doctor`.

To sell as well, add a sandbox token from your billing provider and write your plans and credit packs in a file. `/pricing` then shows them.

## Is it for you

It is made for a Nuxt developer or a small team with a product to sell. That can be a tool that turns photos into comic strips, a writing app paid with credits, or a game with a premium plan.

| Use it when | Pick something else when |
|---|---|
| You build on Nuxt 4, and want sign-in, plans and credits working from the start | You need passwords or social sign-in |
| Your data can be in Convex | Your data has to be in Postgres, MySQL or another database |
| You sell plans, credits or paid AI features | You charge per seat |
| You want the pages too, and to restyle them | Your app is React or Next, or is on Nuxt 5 already |

[Principles](/docs/start/concepts/principles) gives the reason for each "no".

### Compared with other ways

Each of these is a good start for some app. The last column is the work you would do yourself:

| Way | What you get | What is left to you |
|---|---|---|
| **nuxt-backend** | Sign-in, workspaces, billing with credits, email, notifications, AI, the pages for them and a live database | Your product, your own account at each provider, and the legal texts of your business |
| **Convex components, one at a time** | Sign-in, payments, email or rate limits, each as a component of its own | Joining them: workspaces, credits, webhooks and the pages |
| **A Nuxt auth module and a payments SDK** | Sessions, passwords and social sign-in, and payments | The database, workspaces, webhooks, credits, email and the pages |
| **Supabase** | Postgres with auth, storage and live data | Billing, workspaces, most email and the pages |
| **Hosted sign-in, such as Clerk** | Sign-in, user management and organizations, with their UI | The database, credits and email. The service holds the accounts of the people who use your app |
| **[nuxt-convex-module](https://github.com/qruto/nuxt-convex-module) alone** | The same live database and queries in Nuxt | Everything that this package adds |

### What you commit to

The package builds on services, and you have an account of your own at each:

- **Convex** is the one service you can't replace. Your data is in your own account there, and `npx convex export` gives you a copy of all of it. To leave Convex, you would rewrite your server functions. It costs $0 to start, and Starter bills what you use past the free limits ([Costs and limits](/docs/build/data/convex#costs-and-limits)).
- **Billing** goes through a merchant of record: a company that sells to your customers in its own name and handles the sales tax. It keeps a share of each sale, 5% + 50¢ at Polar. Customers, subscriptions and invoices are records at the provider.
- **Email, AI, hosting and error reports** each have a service behind them. Its page has the prices.
- **The law** stays with you. The package has pages for your terms and your privacy policy. They are a starting point, for a lawyer to read ([Legal duties](/docs/ship/compliance)).
- **The package** is open source, under the MIT license. It runs in your app and your accounts, not on a server of ours. If its development stopped, your app would keep running.

You need none of these accounts to start. Add each one when you turn on what it powers: [What powers each](/docs/reference/capabilities#what-powers-each) lists them, with what works before you have one.

### Replacing a provider

Billing has four providers to choose from: [Polar, or Stripe, Dodo and Creem](/docs/build/billing/providers), which are experimental. You can also choose the [AI gateway](/docs/build/ai/models/gateway), the [bot check](/docs/build/auth/sign-in/bots) and the [host](/docs/ship/deploy). Email goes through Resend.

Your code calls `useCredits` or `email.send` and never names a provider, so it stays the same when the provider changes. Existing subscriptions and customers stay with the provider you leave.

## What it is not

Four things people expect at first, and what is true instead:

- **Not a hosted service.** It runs in your Convex account and your Nuxt app. The data and the customers are yours.
- **Not a template to fork.** It is a dependency, so a new version is one `npm install` ([Upgrade](/docs/operate/releases/upgrade)).
- **Not tied to a UI kit.** The pages come styled, and you can [change everything](/docs/build/ui/customize).
- **Not only for people.** Other programs can call your app with [API keys](/docs/build/data/api), and your app can [send webhooks](/docs/build/data/api/webhooks) to its customers' systems.

What comes later, and why, is on the [Roadmap](/docs/start/roadmap).

## Where to go next

::card-group
  :::card{icon="i-pixelarticons-zap" title="Quickstart" to="/docs/start/quickstart"}
  A signed-in app in a few minutes, then a credit bought and spent.
  :::

  :::card{icon="i-pixelarticons-teach" title="Tutorial" to="/docs/start/tutorial"}
  Build Panels, a comic-strip maker, from the starter to production.
  :::

  :::card{icon="i-pixelarticons-gamepad" title="Run the playground" to="/docs/start/playground"}
  A finished app on your own machine, with sample data and no account.
  :::

  :::card{icon="i-pixelarticons-circuit-board" title="How it works" to="/docs/start/concepts/how-it-works"}
  The two halves of the package, and the path of a request between them.
  :::

  :::card{icon="i-pixelarticons-map" title="Capabilities" to="/docs/reference/capabilities"}
  Every feature, with its status and its page.
  :::

  :::card{icon="i-pixelarticons-tools" title="Build" to="/docs/build"}
  Add each feature to your app: auth, billing, email, AI, data and the UI.
  :::
::

## Version and stability

<!-- generated:docs-line (pnpm docs:lookups, from website/shared/docs-version.ts) -->

These docs describe the `0.8.x` line.

<!-- /generated:docs-line -->

A patch release never changes the public API. Until `1.0` a minor release can, and the [changelog](/docs/operate/releases/changelog) lists each change with what to write instead. [Stability](/docs/operate/releases/stability) says what is covered, and what is still experimental.
