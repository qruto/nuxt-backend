---
title: CLI
description: "Every command of npx nuxt-backend: the command tree, the global flags, the one --json envelope, the exit codes and the modes, then each command's flags, side effects and data."
kind: reference
capability: tools
source: src/cli/contract.ts
navigation:
  title: Commands
  icon: i-pixelarticons-terminal
---

`npx nuxt-backend <command>` ships with the package. It sets up, runs, checks, deploys and upgrades your app from the terminal. This page has every command. The rules they all follow come first: flags, the `--json` envelope, exit codes and modes. Then each command has a section with its own flags, what it may change, what its `data` holds, and what an exit code means there beyond [the table](#exit-codes).

```text
nuxt-backend
  init                 first setup: backend files, env example, nuxt.config, agent files
  add <capability>     turn a capability on
  dev                  Nuxt and Convex together
  check                types, tests and setup, in one run
  doctor               every capability's state and findings
  deploy               production, in one command
  env push | rotate
  billing sync | check | reset | resync
  email sync | inbox
  access admit
  backup init | create | restore
  eject <target>       copy a part into the app to own it
  analyze              measure the bundles
  open [target]        open a dashboard
  mcp                  the developer MCP server
```

It is built on `citty` and `std-env`, and a subcommand loads only when it runs.

## Global flags

| Flag | Effect |
|---|---|
| `--cwd <dir>` | The project directory, `.` by default; its `.env` and `.env.local` are read |
| `--json` | [One JSON document](#the-json-envelope) on stdout, progress on stderr |
| `--dry-run` | On every command that writes: write nothing, and print the same envelope, the plan as `data` |
| `--prod` | Act on production, not the dev deployment |
| `--yes` | Confirm what the command would ask about. Writing production always takes it |

A command takes only the global flags it has a use for, and refuses a flag or an argument it does not have. Write flags after the command, with no `--` before them: `npx nuxt-backend deploy --dry-run`. A deployment's env is read by name, and a value is never printed.

## The JSON envelope

Under `--json`, every command but `dev` and `mcp` prints one document of the same shape, when it fails too. This is `doctor --prod --only billing`, each entry shortened:

```json
{
  "schema": "https://nuxt-backend.dev/schemas/doctor.json",
  "ok": false,
  "command": "doctor",
  "version": "0.8.0",
  "dryRun": false,
  "deployment": { "kind": "production", "id": "prod:calm-fox-456" },
  "data": {
    "project": { "package": "^0.8.0", "installed": "0.8.0", "backend": "0.8.0" },
    "status": "failing",
    "capabilities": [{ "name": "billing", "state": "failing", "missingEnv": ["BILLING_ACCESS_TOKEN"], "top": { "id": "billing-access", "status": "fail" } }],
    "findings": [{ "id": "billing-access", "capability": "billing", "status": "fail", "message": "BILLING_ACCESS_TOKEN is not set", "fixable": false }],
    "summary": "1 finding: billing-access"
  },
  "errors": [{ "code": "billing-access", "message": "BILLING_ACCESS_TOKEN is not set", "fix": "npx nuxt-backend open billing --prod", "docs": "https://nuxt-backend.dev/d/billing-access" }],
  "next": ["npx nuxt-backend env push --prod --yes"]
}
```

- **`schema`** is the JSON Schema of the command's document, `data` included: one per command.
- **`ok`** is true exactly when the exit code is `0`. **`version`** is the installed package's. **`dryRun`** is true under `--dry-run`.
- **`deployment`** is the one the command acted on: `kind` is `cloud-dev`, `local`, `anonymous`, `preview`, `production`, `self-hosted`, or `none` when no deployment is configured. `null` when it touches none.
- **`data`** is the command's own result, as its section gives it. Under `--dry-run` it is the plan. `null` when the command did not run.
- **`errors`** lists what failed or waits on someone. `code` is stable, and is the finding's id when a check raised it. `fix` is one command to run, or `null`; `docs` is the page that explains it.
- **`next`** lists what to run next, in order.

The shapes are stable ([Stability](/docs/operate/releases/stability)); the wording of messages is not.

## Exit codes

| Code | Means |
|---|---|
| `0` | Done. Warnings are allowed |
| `1` | A check or a run failed |
| `2` | The command was called wrongly or refused to run: an unknown flag, an argument the command does not take, a missing input, `--prod` without `--yes`, a deployment the flags do not name |
| `3` | It needs a person: a sign-in, or a step in a provider's dashboard. `errors[].fix` says what |
| `4` | A provider or the deployment did not answer. Run it again |
| `130` | Interrupted |

## Modes

No command needs an answer: every input is a flag. At a terminal, a command may ask before a change that no flag names. Without a terminal, in CI or under a coding agent (`std-env`'s `detectAgent`) it never prompts, and `--yes` is implied.

`--json` does not imply `--yes`. At a terminal, a command with `--json` asks nothing: without `--yes` it lists the changes it would have asked about, and makes none.

A write to production always takes `--prod --yes`, except that a person at a terminal may leave out `--yes` and is asked instead. `deploy` needs neither flag, because it writes only production. Reading production (`doctor --prod`, any `--dry-run`) needs no `--yes`. `NO_COLOR` is honored.

Without `--prod`, a command that writes a deployment writes a dev one alone. The Convex CLI picks the deployment: from `CONVEX_DEPLOY_KEY`, else `CONVEX_SELF_HOSTED_URL`, else `CONVEX_DEPLOYMENT`, each read from the shell, `.env.local` or `.env`. When that is production, a preview, or one that doesn't say what it is, the command exits `2`, changes nothing and says how to point it at your dev deployment. A self-hosted backend counts as a dev one when its `BACKEND_ENVIRONMENT` is `development`.

## `init`

Set the app up for the first time. It writes the five files of `backend/`: the managed `convex.config.ts`, `auth.config.ts` and `http.ts`, the generated `config.generated.ts`, and `backend.ts`. `backend.ts` is written once, and re-exports the packaged functions, which you call as `api.backend.*`. A managed file opens with a marker line, and `dev`, `deploy` and `doctor --fix` refresh it; delete the marker and the file is yours.

Beside them it writes `backend/api.lock.json`, the committed list of your public functions, `.env.example`, the module in `nuxt.config`, and the agent files: `AGENTS.md`, `.mcp.json` and the skills ([Project files](/docs/reference/configuration/project-files)). Run it again to restore what is missing: it touches no file you own without `--force`.

| Flag | Effect |
|---|---|
| `--force` | Overwrite `backend.ts`, the lock, an edited managed file and `.env.example`, and replace the agent files another version wrote |
| `--catalog <name>` | Turn billing on too, as [`add billing`](#add) does, with a [first catalog](/docs/build/billing/setup#pick-a-first-catalog): `subscription`, `ai-credits`, `lifetime`, `team` or `api`. A catalog you have is kept, with `--force` too |
| `--agents` | Rewrite only the agent files; `--no-agents` skips them |

<!-- generated:cli-init (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes project files.

**`--json`:** `data` is `{ created, nuxtConfig, agentsMd, mcpJson, skills, pnpmWorkspace, appComponent, devScript, convexDependency, mcpSdkDependency, catalog }`. With `--agents`, it is `{ agentsMd, mcpJson, skills, mcpSdkDependency, pnpmWorkspace }`. `skills` is `{ installed, refreshed, removed, stale }`, each a list of skill names. `pnpmWorkspace` is `created`, `added`, `unchanged`, `manual` or null. `catalog` is what became of the catalog with `--catalog`: `written`, `current`, `kept` or null.

**Exit codes:**

- `0`: done: every file written, or already in place.
- `1`: a file could not be written, or AGENTS.md was left alone: its nuxt-backend markers don't pair up.
- `3`: with `--catalog`: `backend.ts` has a shape init does not edit, so a person adds the two lines it names.

<!-- /generated:cli-init -->

## `add`

Turn one of the twelve [capabilities](/docs/reference/capabilities) on: `add <capability>` writes its config, its env names and the files it cannot do without, then runs `doctor --only <capability>`. Run it again and it changes nothing.

A flag's value that `add` doesn't know exits `2`. A secret is never a flag: `add` looks for it in the environment, `.env` and `.env.local`, and while it is unset it exits `3` and names it.

```bash
npx nuxt-backend add billing --catalog subscription
npx nuxt-backend add email --from "Acme <hello@example.com>"
```

| Flag | Effect |
|---|---|
| `--catalog <name>` | With `billing`: the [first catalog](/docs/build/billing/setup#pick-a-first-catalog) to write, `subscription`, `ai-credits` (the default), `lifetime`, `team` or `api` |
| `--provider <name>` | With `billing`: `polar` (the default), `stripe`, `dodo` or `creem`, written to `.env.local` as `BILLING_PROVIDER` |
| `--from <sender>` | With `email`: written to `.env.local` as `EMAIL_FROM` |

- **`add billing`** writes a first `backend/billing.catalog.ts`, never over one you have, and an empty `billing.generated.ts`, adds the `billing` option to `defineBackend` in `backend.ts`, and lists `BILLING_PROVIDER`, `BILLING_ACCESS_TOKEN` and `BILLING_WEBHOOK_SECRET` in `.env.example`. Without the token, `errors` holds `billing-access`, with `open billing` as its fix. With it, `next` is `env push`, then `billing sync`.
- **`add email`** writes no code, since the templates are packaged: it lists email's env names in `.env.example`. Without `EMAIL_API_KEY` the fix is `open email`, and sign-in codes keep printing in the dev console. With it, `next` is `env push`, then `email sync`.
- `auth`, `data`, `jobs` and `flags` are on from `init`: `add` only runs their checks. Any other capability gets the env names the Capabilities page lists for it.

`add` edits only a `defineBackend` whose options are written out in `backend.ts`. In any other shape it leaves the file alone, names the lines to add, and exits `3`.

<!-- generated:cli-add (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes project files.

**`--json`:** `data` is `{ capability, state, files, env: [{ name, set }], catalog }`. `state` is `live`, `test`, `missing` or `failing`. `files` lists the files it wrote, and `set` says whether a name is set here. Values never appear. `catalog` is what became of the catalog with `billing`: `written`, `current` or `kept`, and null otherwise.

**Exit codes:**

- `0`: the capability is `live` or `test`, or its secret is set here and still needs `env push`.
- `1`: one of the capability's checks failed.
- `3`: it needs a secret, or a step, that only a person can give.

<!-- /generated:cli-add -->

## `dev`

Run Convex and Nuxt together, on the dev deployment and the providers' sandboxes. Arguments after `dev` go to `nuxt dev`. It refreshes the managed files, and the dev server checks its env as it starts (the preflight).

The first run hands the terminal to `convex dev` for the Convex login, then provisions the new deployment's env as `env push` does. Where nobody is at a terminal, that run exits `3`: sign in, or pass `--anonymous`. `dev` runs until you stop it, and prints no envelope.

When Convex can set up no deployment, `dev` exits `1`. If this machine cannot reach Convex, as in a cloud sandbox or behind a firewall that allows only some hosts, it names every host to allow. For `--anonymous` they are `version.convex.dev`, `github.com` and `*.githubusercontent.com`, where the local backend comes from.

It refuses to start when `CONVEX_DEPLOY_KEY` or `CONVEX_DEPLOYMENT` selects production, or a deployment that may be, because every file you save would go there.

| Flag | Effect |
|---|---|
| `--anonymous` | Start on a local deployment that needs no account and no login |

<!-- generated:cli-dev (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes project files; writes the dev deployment.

**Exit codes:**

- `0`: Convex and Nuxt stopped cleanly.
- `1`: no deployment could be set up, its variables could not be written, or Convex failed (dev then exits with Convex's own code).
- `3`: the first run needs a Convex login and there is no terminal to ask at: sign in, or pass `--anonymous`.

<!-- /generated:cli-dev -->

## `check`

Find out whether a change is done: the types, the tests and the setup, one after another. Run it before a commit, and have your coding agent run it before it says that something works.

| Step | What it runs | It fails on |
|---|---|---|
| `types` | `nuxt typecheck` | A type error in the app or in `backend/` |
| `tests` | `vitest run` | A failed test. Skipped in a project without Vitest or without tests |
| `setup` | The checks of [`doctor`](#doctor) | A finding that fails |

| Flag | Effect |
|---|---|
| `--only <steps>` | Run only these steps, comma-separated: `types`, `tests`, `setup` |

A check that could not run never counts as passed. Before the backend has run for the first time there is no `backend/_generated/`, so Nuxt takes every `api.` call for correct and does not read `backend/` at all: `check` then fails with `backend-types-missing`. A file you added while the backend was not running fails with `backend-types-stale`. Both name the command to start.

What does not make it fail, such as a project with no tests or with no deployment to read, is listed in `unchecked`.

`check` changes nothing itself. The type check writes Nuxt's build directory, and your tests do whatever you wrote them to do.

It lists the first 20 failures of each step. `errors[].code` is `type-error`, `test-failed`, the id of a finding, or what kept a step from running.

<!-- generated:cli-check (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** reads only.

**`--json`:** `data` is `{ steps: [{ name, status, summary }], unchecked }`: `name` is `types`, `tests` or `setup`, `status` is `pass`, `fail` or `skipped`, and `unchecked` says what the run left out without failing for it. Backend types it could not check are in `errors`, as `backend-types-missing` or `backend-types-stale`.

**Exit codes:**

- `0`: nothing failed; `unchecked` says what the run left out.
- `1`: a type error, a failed test or a failing finding, or `backend/_generated/` is missing or behind, so the backend's types were not checked.

<!-- /generated:cli-check -->

## `doctor`

Check the project, the deployment and the providers, and print each capability's state above its findings. There is no `info` command: the versions are in the report. `add`, `deploy`, the dev preflight, the DevTools tab and the MCP server show the same results, so they never disagree. A check is one object, `{ id, capability, run, fix? }`, and reads a provider through the provider interface, never its SDK.

| Flag | Effect |
|---|---|
| `--only <capabilities>` | Run only these capabilities' checks, comma-separated. With `--fix`, make only their repairs, and push only their env |
| `--prod` | Check production, and fail the degradations it cannot run with ([Under `--prod`](#under-prod)) |
| `--fix` | Repair what a check's `fix` can: the managed files, env (never with `--force`), the first administrator at a terminal, the provider settings and `email sync`. On production it takes `--prod --yes` |

`doctor` fails when the installed package's public functions differ from `backend/api.lock.json`. `--fix` rewrites the lock and names each function added, removed or changed. Run it after you install a new version.

<!-- generated:cli-doctor (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** reads only; --fix --dry-run: reads only; --fix: writes project files, writes the dev deployment, writes provider accounts; --fix --prod --yes: writes project files, writes production, writes provider accounts.

**`--json`:** `data` is `{ project, status, capabilities, findings, summary, repairs? }`. Each finding is `{ id, capability, title, status, message, fix, docs, fixable }`. With `--fix`, `repairs` names the repairs made.

**Exit codes:**

- `0`: no capability fails: `missing` and `test` are allowed.
- `1`: a capability fails because one of its findings does, or a repair `--fix` made failed.

<!-- /generated:cli-doctor -->

### Capabilities

```text
nuxt-backend doctor · dev:happy-otter-123 (cloud dev deployment)
nuxt-backend 0.8.0 installed

◐ auth          test       Better Auth: sign-in codes print in the dev console, or reach the email provider's test addresses
◐ data          test       Convex, Cloudflare R2: runs on the cloud dev deployment
◐ jobs          test       Convex: runs on the cloud dev deployment
○ billing       missing    Polar, Stripe, Dodo Payments, Creem: BILLING_ACCESS_TOKEN is not set
◐ email         test       Resend: BACKEND_ENVIRONMENT is development: only the provider's test addresses receive mail
◐ notifications test       Web Push: runs on the cloud dev deployment
○ ai            missing    AI SDK, Convex AI Gateway, Vercel AI Gateway: its credits need billing: BILLING_ACCESS_TOKEN is not set
◐ protection    test       Vercel BotID, Cloudflare Turnstile: test mode: the dev server's bot check answers human, as BotID does in development
◐ monitoring    test       Sentry: no DSN is set, so errors go to the dev server's local error log (DevTools › Monitoring)
● flags         live       Convex: flags are evaluated in your own functions: their defaults from code, and the overrides stored on the deployment
○ analytics     missing    Convex: the Revenue view needs billing: BILLING_ACCESS_TOKEN is not set
○ hosting       missing    Vercel: no production deployment yet

1 live · 7 test · 4 missing
```

Each capability reads `live`, `test`, `missing` or `failing`, in green, amber, grey and red on a terminal; one on a provider's test mode, or off production, reads `test`. Each finding that warns or fails links its entry on [Diagnostics](/docs/reference/cli/diagnostics). `doctor --json` prints the `data` of [the envelope above](#the-json-envelope), which its [JSON Schema](https://nuxt-backend.dev/schemas/doctor.json) describes:

- **`project`** holds the versions: the range `package.json` asks for, the one installed, and the one the deployment's backend runs.
- **`status`** is `ok` while every capability is live or test, `degraded` once one is missing, `failing` once one fails.
- **`capabilities`** lists each capability with its state, and its most pressing finding as `top`.
- **`findings`** lists every finding with its `fix`, its `docs` link and `fixable`: whether `--fix` repairs it. One that fails is in `errors` too.
- **`summary`** sums the findings up in one line.

### Under `--prod`

The names of the deployment's variables say which are set, but not their values. So `--prod` also reads:

- `BACKEND_ENVIRONMENT`, on every run whatever `--only` names, since it settles each capability's state
- the origin of `SITE_URL`, compared and never printed
- what production reports of its own email
- the catalog's production ids
- the live site, unless `SITE_URL` is unset, local or plain HTTP

## `deploy`

Take production from nothing to a passing `doctor --prod`, the managed files included. A second run leaves what is already right as it is.

| Flag | Effect |
|---|---|
| `--build` | Run as the host's build command, and take no other flag: it passes the build's own output and exit code on |
| `--sandbox` | Deploy a demo on the providers' test modes |

<!-- generated:cli-deploy (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes production; writes provider accounts; writes project files; --build: writes production, writes a preview deployment.

**`--json`:** `data` is `{ environment, host, steps: [{ id, capability, title, outcome, detail }], doctor }`. `outcome` is `done`, `unchanged`, `planned`, `skipped` or `failed`. `doctor` is `{ pass, warn, fail, failing }` or null. Values never appear.

**Exit codes:**

- `0`: production passes `doctor --prod`, or it was a dry run.
- `1`: a step or `doctor --prod` fails.
- `3`: it stopped at a step only you can take: a sign-in, the site URL, a live key.

<!-- /generated:cli-deploy -->

## `env push`

Sync the backend's env from `.env` and `.env.local` onto the deployment. On a dev deployment it also sets the required variables that are missing.

| Flag | Effect |
|---|---|
| `--prod` | Production, with `--yes`: no value invented but `BACKEND_ENVIRONMENT`, and missing required env fails |
| `--preview [name]` | The preview deployment of that name, or of the branch the CI build names |
| `--defaults preview\|dev` | The project's env defaults for new deployments of that type |
| `--site-url <url>` | The `SITE_URL` to write, replacing the one set |
| `--force [names]` | Replace values already set: the names given, or every one |

<!-- generated:cli-env-push (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes the dev deployment; --prod --yes: writes production; --preview: writes a preview deployment; --defaults: writes project env defaults.

**`--json`:** `data` is `{ results: [{ name, action, detail, outcome, error? }], missingRequired }`. Values never appear.

**Exit codes:**

- `1`: a name could not be set, or a required one has no value.

<!-- /generated:cli-env-push -->

### Preview deployments

`env push --defaults preview` writes the project's preview defaults once, so every new preview starts with an `AUTH_SECRET`, its `SITE_URL` and `BACKEND_ENVIRONMENT=preview`.

## `env rotate`

Rotate a secret, `<name>`, with no sign-out and no refused webhook. The new value goes in beside the old, both are accepted for a window, then the old one is retired. A webhook secret is rotated at the provider too, through the adapter's `rotateSecret` for `BILLING_WEBHOOK_SECRET`. Where a provider makes one only in its dashboard (Stripe, Dodo, Creem), the command changes nothing, reports a `manual` step and exits `3`.

Rotating `AUTH_SECRET` also changes the key that signs sessions: every version of the secret has its own, and Convex reads the new one at once. After an upgrade, push your backend before you rotate: until then, Convex can refuse new sessions for up to ten minutes after the command.

| Flag | Effect |
|---|---|
| `--retire` | `AUTH_SECRET` only, after a leak: make a new value and end every other now |

<!-- generated:cli-env-rotate (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes the dev deployment; writes provider accounts; --prod --yes: writes production, writes provider accounts.

**`--json`:** `data` is `{ name, steps: [{ step, outcome, note? }], state, retiresAt? }`. `outcome` is `done`, `planned`, `skipped` or `manual`. `state` is `rotating`, `rotated` or `unchanged`. Values never appear.

**Exit codes:**

- `3`: the provider creates a webhook secret only in its dashboard (Stripe, Dodo, Creem): the `manual` step says how.

<!-- /generated:cli-env-rotate -->

## `billing sync`

Push `billing.catalog.ts` to the provider, archive the plans it [retires](/docs/build/billing/catalog#retire-a-plan), and write the provider's ids to `billing.generated.ts`. Runs on every provider.

| Flag | Effect |
|---|---|
| `--prod` | Sync the live catalog, and write the production deployment. It takes the live `BILLING_ACCESS_TOKEN` from the shell only, never from `.env.local`, which holds development's |
| `--env <environment>` | `sandbox` or `production`: the billing environment, where it is not the deployment's own. `--prod --env sandbox` syncs the test catalog for the production deployment of a [demo](/docs/ship/deploy/previews#deploy-a-demo-or-staging-app) |
| `--webhook <url>` | Point the webhook endpoint elsewhere than the deployment's `/billing/events`; `off` leaves it alone |
| `--force` | Store the endpoint's secret over a `BILLING_WEBHOOK_SECRET` the deployment already holds. Polar shows a secret only when it makes one, so there the endpoint gets a new one |
| `--adopt <key>=<id>` | Take over objects the provider already has, each by its catalog key and id, comma-separated |

<!-- generated:cli-billing-sync (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes provider accounts; writes project files; writes the dev deployment; --prod --yes: writes provider accounts, writes project files, writes production.

**`--json`:** `data` is `{ environment, log: [{ action, kind, key, id?, note? }], generated, webhook: { url, action, secret, note? } }`. `webhook.action` is `created`, `exists`, `updated`, `would-create`, `would-update` or `skipped`. `webhook.secret` is `stored`, `kept`, `not-stored` or `none`, never the value.

**Exit codes:**

- `0`: synced, or nothing to do: a webhook endpoint it skipped is reported, and is no failure.
- `1`: a product was refused, a discount's per-customer limit did not take, or the webhook's secret could not be stored.
- `3`: no `BILLING_ACCESS_TOKEN` here.
- `4`: the provider did not answer.

<!-- /generated:cli-billing-sync -->

## `billing check`

Compare the provider's catalog and webhook with `billing.catalog.ts` and `billing.generated.ts`. It finds a missing or changed product, an id the provider does not have, a webhook that misses an event, and a capability the provider lacks. It runs doctor's billing checks and `billing sync --dry-run` on whichever provider `BILLING_PROVIDER` names, reads only, and exits `1` when anything differs.

| Flag | Effect |
|---|---|
| `--prod` | Check production's provider environment, deployment and webhook endpoint |

A failing finding is an error under its own id. Any difference is one `billing-differs`, whose `fix` is the `billing sync` to run. A plan that could not be made is one `billing-unplanned`. The developer MCP server's `billing_check` tool answers the same envelope.

<!-- generated:cli-billing-check (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** reads only.

**`--json`:** `data` is `{ environment, findings, differences, warnings, webhook }`. `findings` are doctor's billing findings. `differences` are the entries of `billing sync --dry-run` that would change the provider (`would-*`), or that the sync reports and leaves alone (`drift`). `warnings` are its `warn` entries, and `webhook` is the endpoint as the sync would leave it.

**Exit codes:**

- `0`: the provider matches the catalog, and no billing finding failed.
- `1`: a billing finding failed, the provider differs from the catalog, the deployment has no webhook endpoint there, or the plan could not be made.

<!-- /generated:cli-billing-check -->

## `billing reset`

Start the dev deployment's billing over after `BILLING_ACCESS_TOKEN` moved to another account: it syncs the catalog, clears each billing entity's customer, plan and credits, and starts the free plan again. Dev only: `--prod` exits `2`.

<!-- generated:cli-billing-reset (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes provider accounts; writes project files; writes the dev deployment.

**`--json`:** `data` is `{ sync, cleared: [{ component, table, status, note? }], freePlan: { status, note? } }`. `sync` is the `data` of `billing sync`. A table's `status` is `cleared`, `planned`, `failed` or `skipped`. The free plan's is `queued`, `planned`, `skipped` or `failed`.

**Exit codes:**

- `1`: a table could not be cleared, or the free plan could not be queued.
- `2`: `--prod`, any deployment but a dev one, or one that bills in production.

<!-- /generated:cli-billing-reset -->

## `billing resync`

Rebuild the billing records from the provider: each billing entity's subscriptions, then the entitlements and credit grants they imply. Run it after your webhooks were off for a while, or after you restored a backup. Each subscription keeps the day it started at the provider, so a long-standing customer's [withdrawal period](/docs/ship/compliance/subscriptions#how-the-period-is-counted) does not start again.

| Flag | Effect |
|---|---|
| `--entity <ids>` | Only these billing entities, by id, comma-separated, waiting for each |

<!-- generated:cli-billing-resync (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes the dev deployment; --prod --yes: writes production.

**`--json`:** `data` is `{ status, queued, more, entities: [{ id, outcome }] }`. `status` is `queued` for a sweep of every billing entity, `synced` when `--entity` names them, or `planned`. `queued` counts the first page of a sweep, and `more` says whether others follow. An entity's `outcome` is `synced`, `gone`, `unknown`, `failed` or `planned`. `unknown` means the provider does not know its customer, and its records stay as they were.

A sweep runs on the deployment, which logs each entity it gives up on (`billing.resync_failed`), each one whose customer the provider does not know (`billing.resync_unknown`) and the totals at the end (`billing.resync_done`).

**Exit codes:**

- `0`: the entitlements are queued to be read again, or were read again for each entity `--entity` names.
- `1`: the provider does not know the customer of an entity `--entity` names.
- `2`: the provider knows none of the customers the records link, so `BILLING_ACCESS_TOKEN` names another account: nothing was read.
- `4`: the deployment did not answer, or the provider kept refusing an entity `--entity` names.

<!-- /generated:cli-billing-resync -->

## `email sync`

Create the email topics and the webhook at the email provider, from the code. When the deployment has no `EMAIL_WEBHOOK_SECRET`, it stores the webhook's.

| Flag | Effect |
|---|---|
| `--webhook <url>` | Point the webhook elsewhere than the deployment's `/email/events`; `off` leaves it alone |

<!-- generated:cli-email-sync (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes provider accounts; writes the dev deployment; --prod --yes: writes provider accounts, writes production.

**`--json`:** `data` is `{ log: [{ action, kind, key, id?, note? }], webhook: { url, action, secret }, senders: [{ variable, domain, status?, region, dmarc, dns? }], region, inbound }`. `webhook.secret` is `stored`, `not-stored` or `none`, never the value. A sender's `dns` is what verifies its domain, until it is verified: `{ host, links }` to open, or `{ records }` to add by hand. `inbound` is the support inbox, or `null`.

**Exit codes:**

- `3`: `EMAIL_API_KEY` is not set on the deployment, or may only send.

<!-- /generated:cli-email-sync -->

## `email inbox`

Print the newest messages the dev deployment sent to `<address>`, such as a sign-in code. It refuses production and preview deployments.

<!-- generated:cli-email-inbox (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** reads only.

**`--json`:** `data` is `{ address, messages: [{ from, subject, receivedAt, code }], code }`. The newest message comes first, and `code` is its code. Bodies are never printed.

**Exit codes:**

- `0`: the inbox was read, even if it is empty (`code` is null).
- `2`: `--prod`, a deployment that is not a dev one, or an address with no dev inbox.

<!-- /generated:cli-email-inbox -->

## `access admit`

Let addresses sign up while the app is closed: an invitation for each `<email>`, as the administrator's Access tab gives one, and no email sent.

| Flag | Effect |
|---|---|
| `--label <text>` | What the tab lists them under |
| `--days <n>` | How long they admit: 30 by default, 365 at most |

<!-- generated:cli-access-admit (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes the dev deployment; --prod --yes: writes production.

**`--json`:** `data` is `{ admitted, skipped: [{ email, reason }], expiresAt }`. `reason` is `malformed`, `reserved` or `account`. `expiresAt` is in epoch milliseconds.

**Exit codes:**

- `0`: each address holds an invitation, or was skipped with its reason.

<!-- /generated:cli-access-admit -->

## `backup init`

Set up a weekly encrypted backup of production: a GitHub Actions workflow at the root of the repository, and a key pair ([Back up every week](/docs/operate/runbooks#back-up-every-week)). The public key goes to `backup.pub`, which you commit. The private key goes to `.env.local` alone, as `BACKUP_PRIVATE_KEY`, and is never printed.

A file that exists is left alone, but for `.gitignore` and `.env.local`, which gain lines. The workflow installs the app with its own package manager, from its lockfile, and runs no install script. Its deploy key is the secret `BACKUP_DEPLOY_KEY`. For a self-hosted backend, the secrets are `BACKUP_BACKEND_URL` and `BACKUP_ADMIN_KEY`.

| Flag | Effect |
|---|---|
| `--files` | Copy the files people uploaded too, each week |

<!-- generated:cli-backup-init (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes project files.

**`--json`:** `data` is `{ files, key }`. `files` lists the files it wrote. `key` is `created`, `found` or `elsewhere`: where the private key is, never its value.

**Exit codes:**

- `3`: the workflow needs a lockfile that git doesn't have.

<!-- /generated:cli-backup-init -->

## `backup create`

Make one encrypted copy of a deployment's data: export it, check that the export can be read, and encrypt it for every key in `backup.pub`. Without a key there, it refuses. The unencrypted export exists only while the command runs, in a temporary folder that no other user of the machine can open.

The file is in the [age](https://age-encryption.org) format. Without `--out` its name is `backup-<deployment>-<date>-<time>.zip.age`, in UTC.

| Flag | Effect |
|---|---|
| `--files` | Copy the files people uploaded too, but for those in [your own bucket](/docs/build/data/files/large-files) |
| `--out <file>` | The file to write. One that exists is never overwritten |

<!-- generated:cli-backup-create (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes project files.

**`--json`:** `data` is `{ file, bytes, files, keys }`. `file` is the encrypted copy, `files` says whether uploads are in it, and `keys` counts the public keys it is encrypted for.

**Exit codes:**

- `3`: it needs a sign-in to Convex, or the workflow its deploy key.

<!-- /generated:cli-backup-create -->

## `backup restore`

Put a copy back in place of everything a deployment holds ([Restore production](/docs/operate/runbooks#restore-production)). The whole copy is opened and checked before anything changes, and what the deployment holds now is copied first. With `--dry-run` it stops after the check, and needs no deployment.

The private key is `BACKUP_PRIVATE_KEY`, from the environment or `.env.local`. Without it, the command asks at a terminal. A copy made under another `AUTH_SECRET` has session signing keys this deployment can't read. The restore drops them, and the next sign-in makes a new one.

After the import it starts each job queue again, because the run a queue had scheduled is not part of a copy. Then it runs `backend:resumeAfterRestore`, which lets the data call this deployment's functions, and names the workflows that [can't go on here](/docs/operate/runbooks#restore-to-another-deployment). What was running in a workpool when the copy was made counts as failed, so that it doesn't hold its place there. For what doesn't start, `next` has the command.

| Flag | Effect |
|---|---|
| `--no-safety-copy` | Skip the copy of what the deployment holds now. The accounts deleted since are then not named |

<!-- generated:cli-backup-restore (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes the dev deployment; writes project files; --prod --yes: writes production, writes project files.

**`--json`:** `data` is `{ tables: [{ name, rows }], files, safetyCopy, returned, stoppedWorkflows }`. `files` counts the uploads in the copy, and is `null` for a copy made without them. `safetyCopy` is the encrypted copy of what was there before. `returned` lists the ids of accounts deleted since the copy was made, which are back. `stoppedWorkflows` lists the workflows that were under way and can't go on here, as `{ name, runs }`, and is `null` when the app was not asked.

**Exit codes:**

- `1`: the copy is damaged, or Convex refused the import.
- `3`: it needs the private key, `BACKUP_PRIVATE_KEY`, or a sign-in to Convex.

<!-- /generated:cli-backup-restore -->

## `eject`

Copy a part into the app to own it, stamped with its version: a component, `page:<key>` or `email:<name>` ([Eject a part, page or email](/docs/build/ui/customize#eject)). `eject api` rewrites the re-export in `backend.ts` into the explicit function list, so an upgrade adds none to your API until you add its name.

| Flag | Effect |
|---|---|
| `--list` | Print every target, and change nothing |
| `--force` | Overwrite a file in the way |
| `--diff` | Print what changed upstream in each ejected file since the version in its stamp, or in the one target you name, and change nothing |

<!-- generated:cli-eject (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes project files; --list: reads only; --diff: reads only.

**`--json`:** `data` is `{ target, version, written, todo? }`. `written` lists the files it wrote, each stamped with `version`. With `--list`, `data` is `[{ target, kind, ejected }]`. With `--diff`, it is `[{ target, file, from, to, changes, removed?, diff? }]`.

**Exit codes:**

- `0`: the source was copied.
- `2`: no target or an unknown one, a file in the way without `--force`, or no page file that gives the path nuxt.config sets.

<!-- /generated:cli-eject -->

## `analyze`

Measure the Convex bundle and the Nuxt client and server bundles, with the share the package and your code take in each.

| Flag | Effect |
|---|---|
| `--only <half>` | Measure one half: `convex`, which takes seconds, or `nuxt` |
| `--max-convex <size>` | Exit `1` when the Convex bundle is larger (`8MB`, `500kB`) |
| `--max-client <size>` | The same for the Nuxt client bundle |
| `--max-server <size>` | The same for the Nuxt server bundle |

<!-- generated:cli-analyze (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** reads only.

**`--json`:** `data` is `{ version, ranAt, bundles: [{ id, title, bytes, gzipBytes, sourceMapBytes, parts, packages, shares, insights, notes }], budgets: [{ bundle, flag, limit, bytes, over, grew }], failures: [{ half, message }] }`. `id` is `convex`, `client` or `server`. `bytes` is the size of the code without source maps.

**Exit codes:**

- `0`: measured, and within every budget given.
- `1`: a bundle is over its budget, `backend/_generated/` is missing, or a build failed.

<!-- /generated:cli-analyze -->

## `open`

Open a dashboard in the browser: `convex` (the default), `vercel`, `billing` or `email`. `billing` and `email` open the app's provider, on its sandbox; `--prod` opens production's side.

Where no command prompts ([Modes](#modes)), or with `--json`, it only prints the URL. It is the `fix` of most errors that exit `3`.

<!-- generated:cli-open (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** reads only.

**`--json`:** `data` is `{ target, url, opened }`. `opened` is false when there is no terminal, and under `--json`, which only prints the URL.

**Exit codes:**

- `3`: no Vercel project is linked, or the Convex CLI asks for a login.

<!-- /generated:cli-open -->

## `mcp`

Run the developer MCP server over stdio: a few tools over the commands' own code, each returning its command's `--json`. [`init`](#init) writes it into `.mcp.json`.

- **Read:** `check`, `doctor`, `capabilities`, `billing_check`, `inbox` and `docs` (search, read a page).
- **Write:** `fix` (`doctor --fix`) and `env_push`. Each takes `dry_run`, true by default, and writes only with `dry_run: false` and `confirm: true`.

Every tool carries the protocol's read-only and destructive annotations; `check` is not marked read-only, because it runs your tests. `--prod` reads production, and lists no tool that writes.

After you update the package, restart the server. Until then it runs the old version: the write tools are refused, and the others add a note to their answer.

<!-- generated:cli-mcp (pnpm docs:lookups, from src/cli/contract.ts) -->

**Side effects:** writes the dev deployment; writes project files; writes provider accounts; --prod: reads only.

**Exit codes:**

- `0`: the client closed the connection.
- `1`: @modelcontextprotocol/sdk is not installed.
- `2`: no such project directory, or with `--prod` a deploy key of another deployment.

<!-- /generated:cli-mcp -->

## Not here

The CLI leaves these out on purpose:

- **No `listen`.** A Convex dev deployment has a public URL, so a provider's webhooks reach it directly.
- **No `logs`.** Use `npx convex logs`; a finding prints the exact command.
- **No `env pull`.** Values are never read back from a deployment.
- **No shell completions.** `--help` lists every command.
- **No telemetry.** The CLI sends none.
