---
title: Deploy to production
description: "Take your app live with `npx nuxt-backend deploy`: what the command does, what stays yours, the build command for your host, the same deploy by hand, and which values live where."
kind: how-to
capability: hosting
source: src/cli/deploy.ts
related:
  - /docs/ship/deploy/vercel
  - /docs/ship/checklist
  - /docs/start/concepts/capabilities
navigation:
  icon: i-lucide-rocket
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

It asks for what it needs. A key is read without showing it, held in memory, and written only to your deployment. Then it does these steps:

1. **Deployment.** Finds your production deployment. If there is none, it asks before it creates one.
2. **Values.** Sets `BACKEND_ENVIRONMENT=production`, your address as `SITE_URL`, and the keys you gave. It makes production's own secrets. It never copies them from `.env.local`.
3. **Backend.** Pushes `backend/` to production.
4. **Billing.** Creates your [catalog](/docs/build/billing/catalog) and the webhook at the provider. If this writes new ids to `backend/billing.generated.ts`, commit that file.
5. **Data.** Runs the package's data migrations.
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

In CI or with `--json` it asks nothing. Put `SITE_URL`, `BILLING_ACCESS_TOKEN` and `EMAIL_API_KEY` in the shell. A step whose key is missing is skipped, and the report says so. The command ends with `0` when `doctor --prod` passes, with `3` when it waits for something only you have, such as a key, and with `1` when something else failed.

With `--sandbox`, it deploys a [demo or a staging app](/docs/ship/deploy/staging) instead.

### What stays yours

- **Accounts and domains.** The command never signs up for you. The pages for [Convex](/docs/build/data/convex), your [billing provider](/docs/build/billing/providers), [Resend](/docs/build/email/resend) and [Vercel](/docs/ship/deploy/vercel) show how.
- **Your provider's settings.** You confirm them in its dashboard ([Polar's](/docs/build/billing/providers/polar#recommended-settings), for example).
- **What no command can see.** Go through [Prepare for launch](/docs/ship/checklist) before you open the doors.

## The build command

Set this as the build command on your host. The starter's `vercel.json` has it already:

```bash
npx nuxt-backend deploy --build
```

Each build pushes the backend first, then builds the app against it, then runs the package's data migrations. It needs one value on the host: `CONVEX_DEPLOY_KEY`, with a **production deploy key** from your production deployment's settings in the Convex dashboard.

| Host | Where the build command is | Where the values are |
|---|---|---|
| Vercel | **Settings**, **Build and Deployment** | **Settings**, **Environment Variables** |
| Netlify | **Site configuration**, **Build and deploy** | **Site configuration**, **Environment variables** |
| Cloudflare | The project's build settings | **Variables and Secrets** |

On a first build it fills in `AUTH_SECRET` and `SITE_URL` if production has none. Off Vercel, put `SITE_URL` in the host's values, because only Vercel tells the build its address. It leaves `BACKEND_ENVIRONMENT` alone: until you set it, every provider stays in its test mode.

::note
Convex's own command works too. It doesn't set those two values or run the migrations, so run `npx nuxt-backend upgrade --prod --yes` after you update the package:

```bash
npx convex deploy --cmd 'npm run build' --cmd-url-env-var-name NUXT_PUBLIC_BACKEND_URL
```
::

## The first deploy

The same deploy by hand, one step at a time. `<slug>` is your deployment's name, as in its address.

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

- **Billing:** `npx nuxt-backend billing sync --env production --yes` creates the live products and the webhook. Commit `backend/billing.generated.ts` and deploy again ([Go live](/docs/build/billing/setup#go-live)).
- **Email:** verify your domain at Resend, set `EMAIL_FROM`, and run `npx nuxt-backend email sync --prod --yes` ([Go to production](/docs/build/email/resend#go-to-production)).
- **The rest, if you use it:** [bot protection](/docs/build/auth/sign-in/bots), the [AI gateway](/docs/build/ai/models/gateway#go-to-production) and [error reports](/docs/operate/sentry).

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

It fails on anything a live app can't do without, and opens the live site to check it ([Prepare for launch](/docs/ship/checklist)).

::

## The env split

The host needs a few values. Everything else lives on the Convex deployment. [Environment variables](/docs/reference/configuration/environment-variables) lists every name.

### On the Nuxt host

| Variable | Value |
|---|---|
| `NUXT_PUBLIC_BACKEND_URL` | `https://<slug>.convex.cloud`. The build command sets it |
| `CONVEX_DEPLOY_KEY` | The production deploy key, for the build |
| `PROTECTION_PROOF_SECRET` | The same secret as on the deployment. On Vercel, the bot check needs it. On another host, set it only together with the two challenge keys ([Stop bots](/docs/build/auth/sign-in/bots#elsewhere)) |
| `NUXT_PUBLIC_BACKEND_CHALLENGE_SITE_KEY` | Off Vercel, the key of the [bot check](/docs/build/auth/sign-in/bots#create-the-account) |
| `MONITORING_DSN` | Where the browser and your server report errors ([Sentry](/docs/operate/sentry#keys-and-environment)) |

The app works out the address of the HTTP routes, `https://<slug>.convex.site`, from `NUXT_PUBLIC_BACKEND_URL`. With your own domain or your own Convex backend it can't, so [set it yourself](/docs/ship/deploy/self-hosting).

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

The app deploys like any Nuxt 4 app. These are the hosts we check:

| Host | Checked | What to know |
|---|---|---|
| [Vercel](/docs/ship/deploy/vercel) | nuxt-backend.dev runs there | The bot check is invisible |
| A Node server | CI builds the starter and serves it on every pull request | Your proxy must set `x-forwarded-for`, and pass on the `Host` the browser asked for |
| Netlify, Cloudflare and other hosts Nitro supports | Not by us | The build command and the values above are all it needs |

::warning
Behind a proxy of your own, set `x-forwarded-for` to the visitor's address, and put `PROTECTION_PROOF_SECRET` on both sides. Without them, all your visitors share one [rate limit per address](/docs/ship/security/rate-limits#what-is-limited-already). Links are built on the `Host` header, never on `x-forwarded-host`, because anyone can send that one.
::

## Related

- [Deploy to Vercel](/docs/ship/deploy/vercel): the account, the project, and what your app gets there.
- [Set up preview environments](/docs/ship/deploy/previews): a backend for each branch.
- [Deploy a demo or staging app](/docs/ship/deploy/staging): the real build, on the providers' test modes.
- [Prepare for launch](/docs/ship/checklist): everything to check before you open.
