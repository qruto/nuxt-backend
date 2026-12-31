---
title: Deploy to production
description: "Take your app live with one command, or by hand one step at a time. Find the build command for your host, the values each side needs, and what your own domain or Convex server changes."
kind: how-to
capability: hosting
source: src/cli/deploy.ts
related:
  - /docs/ship/deploy/vercel
  - /docs/ship
  - /docs/reference/capabilities
navigation:
  icon: i-pixelarticons-cloud-upload
---

Your app has two halves. The **backend** runs on your production Convex deployment. The **Nuxt app** runs on your host and talks to it. One command sets up both:

```bash
npx nuxt-backend deploy
```

## In one command

Before you run it, you need:

- **A login to Convex** (`npx convex login`). On Vercel, also link the folder to your project (`npx vercel link`).
- **The address of your app**, such as `https://app.example.com`.
- **The live keys** of your billing provider and of Resend. You can skip a key and run the command again when you have it.

The command asks for what it needs. It doesn't show a key as you enter it, keeps it in memory, and writes it only to your deployment. Then it does these steps:

1. **Deployment.** Finds your production deployment. If there is none, it asks before it creates one.
2. **Values.** Sets `BACKEND_ENVIRONMENT=production`, your address as `SITE_URL`, and the keys you gave. It makes production's own secrets, and never copies them from `.env.local`.
3. **Backend.** Pushes `backend/` to production.
4. **Billing.** Creates your [catalog](/docs/build/billing/catalog) and the webhook at the provider. If this writes new ids to `backend/billing.generated.ts`, commit that file.
5. **Usage warnings.** Has Convex email your team on a day with [unusually high usage](/docs/operate/monitoring#convex-usage), before it becomes a bill.
6. **Email.** Registers Resend's webhook, and creates your [topics](/docs/build/email/preferences).
7. **The app's values.** On Vercel, it writes them into your project. On another host, it prints what to set.
8. **Check.** Runs [`doctor --prod`](/docs/reference/cli#doctor) and says what is left to fix.

Then deploy the app itself, with the [build command](#the-build-command) below.

See what it would do first, without changing anything:

```bash
npx nuxt-backend deploy --dry-run
```

### Run it again

You can run it as often as you like. It looks before it writes, so it changes nothing that is already right, and continues where it stopped.

In CI or with `--json` it asks nothing. Put `SITE_URL`, `BILLING_ACCESS_TOKEN` and `EMAIL_API_KEY` in the shell. A step whose key is missing is skipped, and the report says so. Convex still wants a person before it deletes or fills a large index: the push fails and says so, and you run the command at a terminal. The exit code says how it ended:

- `0`: `doctor --prod` passes.
- `3`: the command waits for something only you have, such as a key.
- `1`: something else failed.

With `--sandbox`, it deploys a [demo or a staging app](/docs/ship/deploy/previews#deploy-a-demo-or-staging-app) instead.

### What stays yours

- **Accounts and domains.** The command never signs up for you. The pages for [Convex](/docs/build/data/convex), your [billing provider](/docs/build/billing/providers), [Resend](/docs/build/email/resend) and [Vercel](/docs/ship/deploy/vercel) show how.
- **Your provider's settings.** You confirm them in its dashboard ([Polar's](/docs/build/billing/providers/polar#recommended-settings), for example).
- **What no command can see.** Go through [Prepare for launch](/docs/ship#prepare-for-launch) before you open to everyone.

## The build command

Set this as the build command on your host. The starter's `vercel.json` has it already:

```bash
npx nuxt-backend deploy --build
```

Each build pushes the backend first, then builds the app against it, then sets the [usage warnings](/docs/operate/monitoring#convex-usage). It needs one value on the host: `CONVEX_DEPLOY_KEY`, with a **production deploy key** from your production deployment's settings in the Convex dashboard.

| Host | Where the build command is | Where the values are |
|---|---|---|
| Vercel | **Settings**, **Build and Deployment** | **Settings**, **Environment Variables** |
| Netlify | **Site configuration**, **Build and deploy** | **Site configuration**, **Environment variables** |
| Cloudflare | The project's build settings | **Variables and Secrets** |

Commit `backend/_generated/` with the rest of your code: the app imports its API from that folder, and a host builds from what you commit.

On a first build, the command fills in `AUTH_SECRET` and `SITE_URL` if production has none. Off Vercel, put `SITE_URL` in the host's values, because only Vercel tells the build its address. The command leaves `BACKEND_ENVIRONMENT` alone: until you set it, every provider stays in its test mode.

::note
Convex's own command works too. It doesn't set `AUTH_SECRET` and `SITE_URL`, so set them in production first:

```bash
npx convex deploy --cmd 'npm run build' --cmd-url-env-var-name NUXT_PUBLIC_BACKEND_URL
```
::

::tip
You can prerender your docs and marketing pages, but not pages that read live data. A page like that keeps a connection open, so `nuxt build` never ends. Turn prerendering off for those pages with `routeRules: { '/app/**': { prerender: false } }`.
::

## The first deploy

These steps do the same deploy by hand. `<slug>` is your deployment's name, as in its address.

::steps{level="3"}

### Get a deploy key

In the Convex dashboard, open the production deployment's settings and generate a **production deploy key** ([Convex](/docs/build/data/convex#go-to-production)). Set it as `CONVEX_DEPLOY_KEY` on your host, and in your shell for the next steps.

### Set production's own values

```bash
openssl rand -base64 32 | npx convex env set --prod AUTH_SECRET
printf %s https://app.example.com | npx convex env set --prod SITE_URL
npx convex env set --prod BILLING_ACCESS_TOKEN   # asks for the live token
npx convex env set --prod EMAIL_API_KEY          # asks for the live key
```

Never reuse development's `AUTH_SECRET`. Then send the rest of `.env.local`:

```bash
npx nuxt-backend env push --prod --dry-run   # shows what it sends, and what is missing
npx nuxt-backend env push --prod --yes
```

It sets `BACKEND_ENVIRONMENT=production`, and leaves alone what production already has ([`env push`](/docs/reference/cli#env-push)).

### Deploy both halves

Set the [build command](#the-build-command) on your host, and deploy.

### Switch the providers over

- **Billing:** `npx nuxt-backend billing sync --prod --yes` creates the live products and the webhook. Commit `backend/billing.generated.ts` and deploy again ([Go live](/docs/build/billing/setup#go-live)).
- **Email:** set `EMAIL_FROM` and run `npx nuxt-backend email sync --prod --yes`. Open the link it prints to verify your domain ([Go to production](/docs/build/email/resend#go-to-production)).
- **The rest, if you use it:** [bot protection](/docs/build/auth/sign-in/bots), the [AI gateway](/docs/build/ai/models/gateway#go-to-production) and [error reports](/docs/operate/monitoring#set-up-sentry).

### Make the first administrator

Sign in to the live app once. Then run this, and enter your address when it asks:

```bash
npx nuxt-backend doctor --fix --prod
```

In a script, name the account yourself:

```bash
npx convex run --prod backend:setUserRole '{"email":"you@example.com","role":"admin"}'
```

Until then, nobody can open `/admin`.

### Check it

```bash
npx nuxt-backend doctor --prod
```

It fails on anything a live app can't do without, and opens the live site to check it ([Prepare for launch](/docs/ship#prepare-for-launch)).

::

## The env split

The host needs a few values. Everything else is set on the Convex deployment. [Environment variables](/docs/reference/configuration/environment-variables) lists every name.

### On the Nuxt host

| Variable | Value |
|---|---|
| `NUXT_PUBLIC_BACKEND_URL` | `https://<slug>.convex.cloud`. The build command sets it |
| `CONVEX_DEPLOY_KEY` | The production deploy key, for the build |
| `PROTECTION_PROOF_SECRET` | The same secret as on the deployment. On Vercel, the bot check needs it. On another host, set it only together with the two challenge keys ([Stop bots](/docs/build/auth/sign-in/bots#elsewhere)) |
| `NUXT_PUBLIC_BACKEND_CHALLENGE_SITE_KEY` | Off Vercel, the key of the [bot check](/docs/build/auth/sign-in/bots#create-the-account) |
| `MONITORING_DSN` | Where the browser and your server report errors ([Sentry](/docs/operate/monitoring#the-keys)) |

The app works out the address of the HTTP routes, `https://<slug>.convex.site`, from `NUXT_PUBLIC_BACKEND_URL`. With your own domain or your own Convex backend it can't, so [set it yourself](#custom-domains-and-self-hosting).

### On the Convex deployment

| Variables | Without them |
|---|---|
| `AUTH_SECRET`, `SITE_URL` | The push fails |
| `BACKEND_ENVIRONMENT` | Every provider stays in test mode, and `doctor --prod` fails |
| `EMAIL_API_KEY`, `EMAIL_FROM`, `EMAIL_WEBHOOK_SECRET` | No email goes out, so nobody gets a sign-in code. Delivery events are refused |
| `BILLING_ACCESS_TOKEN`, `BILLING_WEBHOOK_SECRET` | Nothing can be bought. Payment events are refused |
| `AI_GATEWAY_API_KEY` | Needed only if you don't use Convex's own AI gateway |
| `PROTECTION_PROOF_SECRET` on Vercel, `PROTECTION_CHALLENGE_SECRET_KEY` elsewhere | Nothing checks for bots |
| `PUSH_PUBLIC_KEY`, `PUSH_PRIVATE_KEY` | No push notifications. `env push` makes the pair |
| `MONITORING_DSN` | The backend reports no errors |

`SITE_URL` is your app's public address. Sign-in trusts only this address, and every link in an email starts with it.

[Environments](/docs/start/concepts/environments#backend_environment) explains what each value of `BACKEND_ENVIRONMENT` changes.

## Where it runs

The app deploys like any Nuxt 4 app. The table says which hosts the package is checked on:

| Host | Checked | What to know |
|---|---|---|
| [Vercel](/docs/ship/deploy/vercel) | nuxt-backend.dev runs there | The bot check is invisible |
| A Node server | CI builds the starter and serves it on every pull request | Your proxy must add the visitor to `x-forwarded-for`, and pass on the `Host` the browser asked for |
| Netlify, Cloudflare and other hosts Nitro supports | No | The build command and the values above are all it needs |

::warning
Put `PROTECTION_PROOF_SECRET` on both sides, and check that your host passes on [the visitor's address](/docs/ship/security/rate-limits#the-visitors-address). Without them, all your visitors share one rate limit per address. Links are built on the `Host` header, never on `x-forwarded-host`, because anyone can send that one.
::

## Custom domains and self-hosting

A Convex deployment has two addresses. Your app talks to `https://<slug>.convex.cloud`. Sign-in, webhooks and the AI stream answer on `https://<slug>.convex.site`.

The app works out the second from the first. With your own domain, or your own server, it can't, so you set both.

### Put your own domain in front

Your app's own domain needs nothing here: add it at your host, and set it as `SITE_URL` on the deployment. This part is for a domain in front of the backend, which needs Convex's Professional plan.

Set the domains in the Convex dashboard, in the deployment's settings. When they answer, set both on your host:

| Variable | Value |
|---|---|
| `NUXT_PUBLIC_BACKEND_URL` | The domain that replaces `<slug>.convex.cloud` |
| `NUXT_PUBLIC_BACKEND_SITE_URL` | The domain that replaces `<slug>.convex.site` |

Then move the webhooks to the second one:

```bash
npx nuxt-backend billing sync --prod --yes --webhook https://api.example.com/billing/events
npx nuxt-backend email sync --prod --yes --webhook https://api.example.com/email/events
```

Deploy again. The [security headers](/docs/ship/security#content-security-policy) follow by themselves. `npx nuxt-backend doctor --prod` checks the live page.

### Self-host the backend

Set `CONVEX_SELF_HOSTED_URL` where the Convex CLI and your app can read it, and `NUXT_PUBLIC_BACKEND_SITE_URL` as above. Point the webhooks at your server. Your functions and the package run the same. What Convex's cloud gives you is now yours to do:

- **Say which backend is for development.** Run `npx convex env set BACKEND_ENVIRONMENT development` on it. Without that, a command that writes needs `--prod --yes`, as on production.
- **AI.** Convex's own gateway isn't there. Set `AI_GATEWAY_API_KEY` to a key of Vercel's ([AI gateway](/docs/build/ai/models/gateway)).
- **Backups.** `npx nuxt-backend backup init` sets up a weekly one here too, with your admin key in place of a deploy key ([Back up every week](/docs/operate/runbooks#back-up-every-week)).
- **Error reports.** Actions still report to `MONITORING_DSN`. Queries and mutations don't, because that is a setting of Convex's dashboard ([Monitoring](/docs/operate/monitoring#what-gets-reported)).
- **A proxy in front.** It must add the address that connected to it to `x-forwarded-for`, or write that header anew. A proxy that passes the header on as it came lets a visitor claim any address, and so get around the [rate limits per address](/docs/ship/security/rate-limits#the-visitors-address).

## Related

- [Deploy to Vercel](/docs/ship/deploy/vercel): the account, the project, and what your app gets there.
- [Set up previews and staging](/docs/ship/deploy/previews): a backend for each branch, and a demo on the providers' test modes.
- [Prepare for launch](/docs/ship#prepare-for-launch): everything to check before you open.
- [Convex](/docs/build/data/convex): the account, the keys and the plans.
- [Receive webhooks safely](/docs/ship/security/webhooks): the routes on the second address.
