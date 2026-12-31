---
name: nuxt-backend-ship
description: Testing and shipping a Nuxt app on nuxt-backend. Convex function tests with backendTest and asUser, page tests over a mock backend, the lint preset, deploying the Convex backend and the Nuxt app together with nuxt-backend deploy, the env split between the host and the deployment, pushing production and preview env with env push, the production catalog sync, doctor --prod and the launch checklist, encrypted weekly backups and restores, webhooks, rate limits and custom domains. Use when writing tests, setting up CI or a host's build, deploying, preparing a production launch, rotating a secret, or debugging a production setup. Read the nuxt-backend core skill first.
---

# nuxt-backend: test and ship

A production deploy is two things: the **Convex deployment** (functions, components, its own env)
and the **Nuxt app** on its host, pointed at that deployment. The `nuxt-backend` core skill holds
the rules every change follows. Commands that write production run only when the user asks.

## Test and lint

- `backendTest(schema, modules)` from `nuxt-backend/test` builds the app in
  `convex-test`; `asUser(t, { email, role, workspace, workspaceRole })` signs a caller in with real
  claims and a personal workspace; `ada.upload()`, `drain(t, vi)`, `seedBilling`, `stubStorage()` beside it.
- Install first: `npm install -D vitest convex-test @edge-runtime/vm` for functions (environment
  `edge-runtime`), `@nuxt/test-utils @vue/test-utils happy-dom` for pages (environment `nuxt`).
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
the Convex dashboard). Each build pushes `backend/` and builds the app against it. Plain
`npx convex deploy --cmd …` works too, once `AUTH_SECRET` and `SITE_URL` are set.

- **In git:** `backend/_generated/`. The app imports its API from it, so a build without it fails.
- **On the host:** `CONVEX_DEPLOY_KEY`. The build sets `NUXT_PUBLIC_BACKEND_URL`;
  `NUXT_PUBLIC_BACKEND_SITE_URL` is for a custom domain or a self-hosted deployment.
- **On the deployment:** `AUTH_SECRET` and `SITE_URL` (required: the push fails without them),
  `BACKEND_ENVIRONMENT`, and the optional `EMAIL_*` and `BILLING_*`. `SITE_URL` is the app's public
  origin: the only trusted browser origin and the base of every emailed link.

### The first production deploy

`npx nuxt-backend deploy` takes production from nothing to a passing `doctor --prod`: it finds or
creates the production deployment, sets `BACKEND_ENVIRONMENT=production`, makes production's own
secrets, pushes the backend, syncs the catalog, sets Convex's usage warnings (an email, never a stop),
registers both webhooks, writes the app's env into the linked Vercel project and runs `doctor --prod`.
It is safe to run again. Run `--dry-run` first.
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
`BACKEND_ENVIRONMENT=production`, `npx nuxt-backend billing sync --prod --yes` creates its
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
or preview deploy key. Without `--prod`, a command that writes is refused on anything but a dev deployment. For an agent, `npx nuxt-backend mcp --prod`
serves the same reads as MCP tools, `doctor` among them, and lists no tool that writes
(https://nuxt-backend.dev/docs/start/agents#the-developer-mcp-server). Fix each failure with its fix line, then walk
the launch list: https://nuxt-backend.dev/docs/ship#prepare-for-launch. Every printed message has its fix in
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

## Back up and restore

`npx nuxt-backend backup init` sets up a weekly copy of production: a GitHub Actions workflow that exports the
data, encrypts it for the public keys in `backup.pub` (committed) and keeps it five weeks. Tell the user to put
`BACKUP_PRIVATE_KEY` from `.env.local` in a password manager and to add the `BACKUP_DEPLOY_KEY` secret on GitHub.
Before a risky change: `npx nuxt-backend backup create --prod`.

- A copy holds personal data. Never upload or commit one that is not encrypted, and never print, copy or
  commit `BACKUP_PRIVATE_KEY`.
- `npx nuxt-backend backup restore <file> --dry-run` opens and checks a copy and changes nothing. Without the
  flag it replaces **everything** the dev deployment holds. Production takes `--prod --yes`, and only when the
  user asks for that restore. It first saves the current state as `before-restore-*.zip.age`: keep that file.
- A copy of another deployment, a new one included: the restore names the workflows that can't go on there.
  Tell the user to start again the ones they need. AI jobs that waited start, and the ones that were running fail as `stalled`.
- After a restore of production: `billing resync --prod --yes`, erase again the accounts it names whose owners
  asked for it, then `doctor --fix --prod`. https://nuxt-backend.dev/docs/operate/runbooks#restore-production

## Monitor

With `@sentry/nuxt` installed and a DSN set (`MONITORING_DSN`), the module reports errors from the
browser, the Nuxt server and, with `MONITORING_DSN` on the deployment, the backend's actions and job
check-ins (`nuxt-backend/server`, experimental). Point an uptime check at
`/api/backend/health`. Never invent or print a DSN. The detail is in
[references/operate.md](references/operate.md).

## Flags and kill switches

Declare flags under the `flags` key of `defineBackend`, each with a default and a description;
guard a function with `backend.flags.requireFlag(ctx, key)`, a page with `useFlag(key)`. The package's own switches are
`pause_signups`, `pause_checkout`, `pause_ai` and `maintenance`. Never flip a switch in production
unless the user asks. Overrides, rollouts, key rules and the audit trail are in
[references/operate.md](references/operate.md).

## Tasks

<!-- generated:tasks -->
**Test**

- [Test backend functions](https://nuxt-backend.dev/docs/test/functions): Run your Convex functions in Vitest as any signed-in person, with plans, credits, files and scheduled work, and no deployment.
- [Test pages over a mock backend](https://nuxt-backend.dev/docs/test/pages): Mount your pages and the ready-made components in Vitest with a fake session and fake data, and see them signed in, signed out, loading and failed.
- [Run end-to-end and load tests](https://nuxt-backend.dev/docs/test/e2e): Test sign-in, payments and whole flows in a real browser with Playwright. Then find out with k6 how many people your app can serve at once.
- [Check every change in CI](https://nuxt-backend.dev/docs/test/ci): Lint, type-check and test every pull request in GitHub Actions, browser tests included, and check production with doctor before a release.
- [Test your app](https://nuxt-backend.dev/docs/test): Pick the test that fits your change, from functions in memory to the real app in a browser and a load test before launch.

**Ship**

- [Deploy to Vercel](https://nuxt-backend.dev/docs/ship/deploy/vercel): Put your app on Vercel, from the template or your own project. Set its region and values, then turn on the bot check, analytics and rate limits that Vercel adds.
- [Set up previews and staging](https://nuxt-backend.dev/docs/ship/deploy/previews): Give every branch a backend of its own, with every provider in test mode. Run a public demo or a staging copy the same way, on a deployment that stays.
- [Deploy to production](https://nuxt-backend.dev/docs/ship/deploy): Take your app live with one command, or by hand one step at a time. Find the build command for your host, the values each side needs, and what your own domain or Convex server changes.
- [Tune rate limits](https://nuxt-backend.dev/docs/ship/security/rate-limits): Change the limits the package sets on sign-in codes, invitations, AI calls and writes, add limits for your own functions, and raise the app-wide ceilings before a launch. Reach for `nuxt-backend/server`.
- [Receive and replay webhooks](https://nuxt-backend.dev/docs/ship/security/webhooks): Connect your billing and email providers to your app, read the log of what they sent, and get back a payment or an email event your app missed. Reach for `nuxt-backend/http`.
- [Rotate secrets](https://nuxt-backend.dev/docs/ship/security/secrets): Replace the auth secret, the webhook secrets and the provider keys without signing anyone out or losing a webhook, and see what to do after a leak.
- [Secure your supply chain](https://nuxt-backend.dev/docs/ship/security/supply-chain): Keep poisoned packages out of your app with a few install settings, a locked-down CI and a review of agent files. Then verify the nuxt-backend release you install.
- [Make your app accessible under EU law](https://nuxt-backend.dev/docs/ship/compliance/accessibility): What the European Accessibility Act asks of an app sold to consumers in the EU, how to check your own pages, and how to publish an accessibility statement. Not legal advice.
- [Disclose AI-generated content](https://nuxt-backend.dev/docs/ship/compliance/ai-transparency): What Article 50 of the EU AI Act asks of an app that generates content or chats with people. Covers who answers for each duty, and how to label what a model made. Not legal advice.
- [Moderate user content](https://nuxt-backend.dev/docs/ship/compliance/moderation): Take reports about what people publish in your app, give reasons for each decision, and handle appeals, intimate images, crimes and known child abuse material. Not legal advice.
- [Follow email law](https://nuxt-backend.dev/docs/ship/compliance/email-law): Learn when you may send marketing email, what it must contain, and what Gmail, Yahoo and Outlook ask before they deliver it. Not legal advice.
- [Follow subscription law](https://nuxt-backend.dev/docs/ship/compliance/subscriptions): Follow the rules on withdrawal, renewal and cancelling when you sell plans, credits or digital content, and see what the package, your billing provider and you each do. Not legal advice.
- [Ship to production](https://nuxt-backend.dev/docs/ship): Take your app live with one command, check production with doctor and a launch checklist, and see what protects your app and which laws apply to it.

**Operate**

- [Monitor errors and uptime](https://nuxt-backend.dev/docs/operate/monitoring): Connect Sentry to get a report when something breaks, an alert before a quota runs out, and a check that your app is up. Reach for `nuxt-backend/server`.
- [Roll out features and pause services](https://nuxt-backend.dev/docs/operate/flags): Show a new feature to some people first, then to everyone, without a deploy. Pause sign-ups, checkout or AI with one switch when something goes wrong. Reach for `nuxt-backend/access`.
- [Respond to incidents and restore](https://nuxt-backend.dev/docs/operate/runbooks): Find the steps for what breaks in production, from webhooks that fail to a secret that leaked. Back up every week, restore a backup, and undo a deploy.
- [Upgrade to a new version](https://nuxt-backend.dev/docs/operate/releases/upgrade): Move your app to a new release: install it, repair the project's files, check your code, then deploy.
- [Monitor production](https://nuxt-backend.dev/docs/operate): Where to look once real people use your app: what is up, what failed, what it costs, and what to do about it.
<!-- /generated:tasks -->

## The API

[references/api.md](references/api.md) lists the import paths of this area and the `doctor` and
`env push` flags, each with its doc comment's first sentence.
