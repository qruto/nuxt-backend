---
name: nuxt-backend-ship
description: Testing and shipping a Nuxt app on nuxt-backend. Convex function tests with backendTest and asUser, page tests over a mock backend, the lint preset, deploying the Convex backend and the Nuxt app together with nuxt-backend deploy, the env split between the host and the deployment, pushing production and preview env with env push, the production catalog sync, doctor --prod and the launch checklist, webhooks, rate limits and custom domains. Use when writing tests, setting up CI or a host's build, deploying, preparing a production launch, rotating a secret, or debugging a production setup. Read the nuxt-backend core skill first.
---

# nuxt-backend: test and ship

A production deploy is two things: the **Convex deployment** (functions, components, its own env)
and the **Nuxt app** on its host, pointed at that deployment. The `nuxt-backend` core skill holds
the rules every change follows. Commands that write production run only when the user asks.

## Test and lint

- `backendTest(schema, modules)` from `nuxt-backend/test` builds the app in
  `convex-test`; `asUser(t, { role, workspace, agent })` signs a caller in with real claims and a
  personal workspace; `t.upload()`, `drain(t, vi)`, `seedBilling`, `stubStorage()` beside it.
- `plugins: [backendVitest()]` from `nuxt-backend/test-utils` in each Vitest project: it lets
  `nuxt-backend/test` run from the installed package. Page tests: `mockBackend()` beside it.
- `backendEslint()` from `nuxt-backend/eslint` applies Convex's lint rules to `backend/`:
  `export default withNuxt(backendEslint())`. It needs `@convex-dev/eslint-plugin` installed.

## Deploy

Set the host's build command, for production and for previews:

```bash
npx nuxt-backend deploy --build
```

with a production deploy key, `CONVEX_DEPLOY_KEY`, in the host's environment (the user makes it in
the Convex dashboard). Each build pushes `backend/`, builds the app against it and runs the package's
data migrations. Plain `npx convex deploy --cmd …` works too, but runs no migrations: follow it with
`npx nuxt-backend upgrade --prod --yes` after a package update.

- **On the host:** `CONVEX_DEPLOY_KEY`. The build sets `NUXT_PUBLIC_BACKEND_URL`;
  `NUXT_PUBLIC_BACKEND_SITE_URL` is for a custom domain or a self-hosted deployment.
- **On the deployment:** `AUTH_SECRET` and `SITE_URL` (required: the push fails without them),
  `BACKEND_ENVIRONMENT`, and the optional `EMAIL_*` and `BILLING_*`. `SITE_URL` is the app's public
  origin: the only trusted browser origin and the base of every emailed link.

### The first production deploy

`npx nuxt-backend deploy` takes production from nothing to a passing `doctor --prod`: it finds or
creates the production deployment, sets `BACKEND_ENVIRONMENT=production`, makes production's own
secrets, pushes the backend, syncs the catalog, registers both webhooks, writes the app's env into the
linked Vercel project and runs `doctor --prod`. It is safe to run again. Run `--dry-run` first.
`--sandbox` deploys a demo or staging app, with every provider in test mode.

A key only the user holds (`SITE_URL`, `BILLING_ACCESS_TOKEN`, `EMAIL_API_KEY`) comes from the shell or
a terminal prompt; under `--json` or in CI that step is skipped. Never paste a secret into its arguments.

## Push the production env

```bash
CONVEX_DEPLOY_KEY=prod:... npx nuxt-backend env push --prod --dry-run   # the plan
CONVEX_DEPLOY_KEY=prod:... npx nuxt-backend env push --prod --yes             # forward
```

`--prod` forwards what `.env.local` holds, invents no value but `BACKEND_ENVIRONMENT` (`production`,
derived from the deployment), and fails on missing required env. A value already set stays unless
`--force <NAME>` names it (`--prod` refuses a bare `--force`). Values go on stdin, never as
arguments. Never print a secret; rotate one with `npx nuxt-backend env rotate`, never by pasting a
new `AUTH_SECRET`, which signs everyone out.

Billing in production is its own object set: with the production token and
`BACKEND_ENVIRONMENT=production`, `npx nuxt-backend billing sync --env production --yes` creates its
products, webhook and secret. Only `production` leaves the test modes; a demo or staging app sets
`sandbox`.

## Check production

```bash
CONVEX_DEPLOY_KEY=prod:... npx nuxt-backend doctor --prod
```

`--prod` shows production's capabilities, checks the production deployment and turns the optional
tier's designed degradations into failures: no email transport, no billing token, a webhook route that refuses every event, the
dev-only origin flag left set. It reads what the names alone cannot say: test mode, the billing
environment and the sender left at their unset defaults fail (set to test mode or the sandbox on
purpose, they warn), and production reports its sending domain, bounces and quota itself. Then it
probes the live site `SITE_URL` names: HTTPS and HSTS, the CSP, the deployment the page talks to,
a gated page, the docs for agents and the health endpoint. It refuses a dev
or preview deploy key. For an agent, `npx nuxt-backend mcp --prod`
serves the same reads as MCP tools, `doctor` among them, and lists no tool that writes
(https://nuxt-backend.dev/docs/start/agents/developer-mcp). Fix each failure with its fix line, then walk
the launch list: https://nuxt-backend.dev/docs/ship/checklist. Every printed message has its fix in
https://nuxt-backend.dev/docs/operate/troubleshooting.

## Measure the bundles

`npx nuxt-backend analyze` measures the Convex bundle (the alpha `@convex-dev/bundle-analyzer`, pointed
at `backend/`; an optional peer, so install it once with `npm install -D @convex-dev/bundle-analyzer@0.1.2`)
and the Nuxt client and server bundles: the largest packages, the share `nuxt-backend` and the app's own
code take, and insights such as a package bundled twice. `--only convex` answers in
seconds and skips the Nuxt build. For CI, `--max-convex 8MB --max-client 350kB --max-server 3MB` exits `1`
over a budget and names what grew; `--json` prints the report. It needs `backend/_generated/`; `doctor` reads its last run.

## Previews and custom domains

- On Vercel, `deploy --build` with a preview deploy key gives each branch a deployment of its own, with its
  `AUTH_SECRET`, its address as `SITE_URL` and `BACKEND_ENVIRONMENT=preview`.
- On another host the build can't know the branch's address. Pass it:
  `npx nuxt-backend env push --preview --site-url <origin>` in the build, or once for the project
  `npx nuxt-backend env push --defaults preview --site-url <origin>`.
- On custom domains nothing is derived: set both `NUXT_PUBLIC_BACKEND_*` URLs on the host, and point the
  provider webhooks (`/billing/events`, `/email/events`) at the custom HTTP-actions origin.

## Legal and safety pages

Never call an app compliant. The package gives facts and tools, and the user decides with a lawyer:
https://nuxt-backend.dev/docs/ship/compliance. For an image that matches known child abuse material, follow
https://nuxt-backend.dev/docs/ship/compliance/moderation#known-abuse-material: never open, download or forward it.

## Monitor

With `@sentry/nuxt` installed and a DSN set (`MONITORING_DSN`), the module reports errors from the
browser, the Nuxt server and, with `MONITORING_DSN` on the deployment, the backend's actions and job
check-ins (`nuxt-backend/server`, experimental). Point an uptime check at
`/api/backend/health`. Never invent or print a DSN. The detail is in
[references/operate.md](references/operate.md).

## Flags and kill switches

Declare flags with `defineFlags` from `nuxt-backend/flags`, as the `flags` key of `defineBackend`;
guard a function with `backend.flags.requireFlag(ctx, key)`, a page with `useFlag(key)`. The package's own switches are
`pause_signups`, `pause_checkout`, `pause_ai` and `maintenance`. Never flip a switch in production
unless the user asks. Overrides, rollouts, key rules and the audit trail are in
[references/operate.md](references/operate.md).

## Tasks

<!-- generated:tasks -->
**Test**

- [Test backend functions](https://nuxt-backend.dev/docs/test/functions): Run your Convex functions in Vitest as any signed-in person, with plans, credits, files and scheduled work, and no deployment.
- [Test pages over a mock backend](https://nuxt-backend.dev/docs/test/pages): Mount your pages and the ready-made components in Vitest over a made-up session and made-up data: signed in, signed out, loading and failed.
- [Run end-to-end tests](https://nuxt-backend.dev/docs/test/e2e): Drive the real app in a browser with Playwright: sign in with a code, pay with a test card, and check what people see.
- [Load-test before launch](https://nuxt-backend.dev/docs/test/load): Find out how many people your app can serve at once: which pages to load, a k6 script, and what gives way first.
- [Check every change in CI](https://nuxt-backend.dev/docs/test/ci): A GitHub Actions workflow that lints, type-checks and tests every pull request, runs the browser tests on a throwaway deployment, and holds a release until doctor passes.
- [Test your app](https://nuxt-backend.dev/docs/test): Which test fits which change: functions in memory, pages over a mock backend, the real app in a browser, and a load test before launch.

**Ship**

- [Deploy to Vercel](https://nuxt-backend.dev/docs/ship/deploy/vercel): Put your app on Vercel: start from the template or bring your own project, set the region and the values, and turn on what Vercel adds, from the bot check to analytics and rate limits at the edge.
- [Set up preview environments](https://nuxt-backend.dev/docs/ship/deploy/previews): Give every branch a backend of its own: a preview deploy key on your host, the values each preview starts with, and what works there.
- [Deploy a demo or staging app](https://nuxt-backend.dev/docs/ship/deploy/staging): Run a public demo or a staging copy with BACKEND_ENVIRONMENT=sandbox: the real build, with every provider in its test mode, and what such a deployment refuses.
- [Self-host and add domains](https://nuxt-backend.dev/docs/ship/deploy/self-hosting): Put your own domain in front of the backend, or run Convex yourself: the one extra address to set, and what to move with it.
- [Deploy to production](https://nuxt-backend.dev/docs/ship/deploy): Take your app live with `npx nuxt-backend deploy`: what the command does, what stays yours, the build command for your host, the same deploy by hand, and which values live where.
- [Prepare for launch](https://nuxt-backend.dev/docs/ship/checklist): Run `doctor --prod`, which fails on everything a live app can't do without, then go through the list of what no command can see: auth, email, billing, AI, privacy and the app itself.
- [Tune rate limits](https://nuxt-backend.dev/docs/ship/security/rate-limits): Change the limits the package sets on sign-in codes, invitations, AI calls and writes, add limits for your own functions, and raise the app-wide ceilings before a launch. Reach for `nuxt-backend/server`.
- [Receive webhooks](https://nuxt-backend.dev/docs/ship/security/webhooks): Point your billing and email providers at your app, know what every answer means, and read the log of deliveries. Each webhook is checked before it counts and runs once. Reach for `nuxt-backend/http`.
- [Rotate secrets](https://nuxt-backend.dev/docs/ship/security/secrets): Replace the auth secret, the webhook secrets and the provider keys without signing anyone out or losing a webhook, on a schedule or right after a leak.
- [Secure your supply chain](https://nuxt-backend.dev/docs/ship/security/supply-chain): Keep poisoned packages out of your app: install from the lockfile, wait a day before new releases, allow install scripts by name, review agent files, harden CI, and verify the nuxt-backend release you install.
- [Make your app accessible under EU law](https://nuxt-backend.dev/docs/ship/compliance/accessibility): What the European Accessibility Act asks of an app sold to consumers in the EU, how to check your own pages, and how to publish an accessibility statement. Not legal advice.
- [Disclose AI-generated content](https://nuxt-backend.dev/docs/ship/compliance/ai-transparency): What Article 50 of the EU AI Act asks of an app that generates content or chats with people, who answers for each duty, and how to label what a model made. Not legal advice.
- [Moderate user content](https://nuxt-backend.dev/docs/ship/compliance/moderation): When people upload or publish in your app: a report form anyone can use, reasons for each decision, appeals, the 48-hour removal of intimate images, crimes, and what to do about known child abuse material. Not legal advice.
- [Follow email law](https://nuxt-backend.dev/docs/ship/compliance/email-law): When you may send marketing email, what it must contain, and what Gmail, Yahoo and Outlook ask before they deliver it; which parts the package handles, and which are yours. Not legal advice.
- [Follow subscription law](https://nuxt-backend.dev/docs/ship/compliance/subscriptions): The EU right to withdraw and its button, consent and reminders around renewal, cancelling online, and digital content bought once; what the package and your billing provider do, and what you decide. Not legal advice.
- [Set a minimum age](https://nuxt-backend.dev/docs/ship/compliance/age): Choose the minimum age your app accepts, ask for it at sign-up, and know what COPPA and GDPR Art. 8 ask when children could sign up. Not legal advice.

**Operate**

- [Monitor errors and uptime](https://nuxt-backend.dev/docs/operate/monitoring): Get a report when something breaks, in the browser, on the server or in the backend, an alert before a quota runs out, and a check that your app is up. Reach for `nuxt-backend/server`.
- [Sentry](https://nuxt-backend.dev/docs/operate/sentry): Create the Sentry project your errors go to, connect it to your app and your deployment, watch the health endpoint, and decide who gets an alert.
- [Roll out features and pause services](https://nuxt-backend.dev/docs/operate/flags): Show a new feature to some people first, then to everyone, without a deploy. And pause sign-ups, checkout or AI with one switch when something goes wrong. Reach for `nuxt-backend/flags`.
- [Respond to incidents](https://nuxt-backend.dev/docs/operate/runbooks): Steps for what breaks in production: webhooks that fail, a provider that is down, AI that costs too much, too many requests, a secret that leaked, and an account that wasn't deleted.
- [Replay a webhook delivery](https://nuxt-backend.dev/docs/operate/replay): Get a payment or an email event back after your app missed it: ask Polar or Resend to send it again, from the admin console or your own code, and what to do on Stripe, Dodo and Creem.
- [Back up, restore and roll back](https://nuxt-backend.dev/docs/operate/backup): Make a copy of your production data, go back to it without losing step with your providers, and undo a deploy that went wrong.
- [Monitor production](https://nuxt-backend.dev/docs/operate): Where to look once real people use your app: what is up, what failed, what it costs, and what to do about it.
<!-- /generated:tasks -->

## The API

[references/api.md](references/api.md) lists the import paths of this area and the `doctor` and
`env push` flags, each with its doc comment's first sentence.
