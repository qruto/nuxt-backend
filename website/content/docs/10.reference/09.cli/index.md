---
title: CLI
description: "npx nuxt-backend in 0.7.0: the command tree, the global flags, the one --json envelope, the exit codes and the modes, then each command's flags, side effects and data."
kind: reference
capability: tools
source: src/cli/contract.ts
status: changing
changedBy: D1
navigation:
  title: Commands
  icon: i-lucide-terminal
---

`npx nuxt-backend <command>` ships with the package and covers an app's life from the terminal. The rules every command keeps come first: flags, the `--json` envelope, exit codes and modes. Then each command's section gives its flags and its contract: what it may change, what its `data` holds, what an exit code means there.

```text
nuxt-backend
  init                 first setup: backend files, env example, nuxt.config, agent files
  add <capability>     turn a capability on
  dev                  Nuxt and Convex together
  doctor               every capability's state and findings
  deploy               production, in one command
  upgrade              move the app to the installed version
  env push | rotate
  billing sync | check | reset | resync
  email sync | inbox
  access admit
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
| `--yes` | Confirm what the command would ask about |
| `--quiet` | Print the result alone, without progress |

A deployment's env is read by name, and a value is never printed.

## The JSON envelope

Under `--json` every command prints one document of one shape, when it fails too. This is `doctor --prod --only billing`, each entry shortened:

```json
{
  "schema": "https://nuxt-backend.dev/schemas/doctor.json",
  "ok": false,
  "command": "doctor",
  "version": "0.7.0",
  "dryRun": false,
  "deployment": { "kind": "production", "id": "prod:calm-fox-456" },
  "data": {
    "project": { "package": "^0.7.0", "installed": "0.7.0", "backend": "0.7.0" },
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
- **`deployment`** is the one the command acted on: `kind` is `cloud-dev`, `local`, `anonymous`, `preview`, `production` or `self-hosted`. `null` when it touches none.
- **`data`** is the command's own result, as its section gives it. Under `--dry-run` it is the plan.
- **`errors`** lists what failed or waits on someone. `code` is stable, and is the finding's id when a check raised it. `fix` is one command to run, or `null`; `docs` is the page that explains it.
- **`next`** lists what to run next, in order.

The shapes are stable ([Stability](/docs/ship/releases/stability)); the wording of messages is not.

## Exit codes

| Code | Means |
|---|---|
| `0` | Done. Warnings are allowed |
| `1` | A check or a run failed |
| `2` | Usage, or a refusal: an unknown flag, a missing input, `--prod` without `--yes`, a deploy key for another deployment |
| `3` | It needs a person: a sign-in, or a step in a provider's dashboard. `errors[].fix` says what |
| `4` | A provider or the deployment did not answer. Run it again |
| `130` | Interrupted |

## Modes

No command needs an answer: every input is a flag. At a terminal a command may ask before a change you did not spell out. Without a TTY, in CI or under a coding agent (`std-env`'s `hasTTY`, `isCI` and `isAgent`) it never prompts, and `--yes` is implied. `--json` implies neither: at a terminal a command under it asks nothing, and without `--yes` it lists the changes it would have asked about and makes none. Production is the exception: writing it needs `--prod --yes` spelled out, in every mode. Reading it (`doctor --prod`, any `--dry-run`) does not. `NO_COLOR` is honoured.

## `init`

First setup. It writes the five files of `backend/`: the managed `convex.config.ts`, `auth.config.ts` and `http.ts`, the generated `config.generated.ts`, and `backend.ts`, written once, which re-exports the packaged functions, called as `api.backend.*`. You write none by hand. A managed file opens with a marker line, and `dev`, `deploy`, `upgrade` and `doctor --fix` refresh it; delete the marker and the file is yours.

Beside them it writes `backend/api.lock.json`, the committed list of your public functions, `.env.example`, the module in `nuxt.config`, and the agent files: `AGENTS.md`, `.mcp.json` and the skills ([Project files](/docs/reference/configuration/project-files)). Run it again to restore what is missing: it touches no file you own without `--force`. `--agents` rewrites only the agent files, and `--no-agents` skips them.

**Side effects:** writes project files. **`data`:** `{ created, nuxtConfig, agentsMd, mcpJson, skills }`.

## `add`

Turn one of the twelve [capabilities](/docs/reference/capabilities) on: `add <capability>` writes its config, env names and files, then runs `doctor --only <capability>`. Every input is a flag with a default; one with none, or a value the capability does not know, exits `2`, and `errors[0].message` names the flag. A secret is never a flag: `add` reads it from the environment or `.env.local`, and exits `3` while it is unset.

```bash
npx nuxt-backend add billing
npx nuxt-backend add email --from "Acme <hello@acme.com>"
```

- **`add billing`** writes a starter `backend/billing.catalog.ts`, adds the `billing` option to `defineBackend` in `backend.ts`, and adds `BILLING_PROVIDER`, `BILLING_ACCESS_TOKEN` and `BILLING_WEBHOOK_SECRET` to `.env.example` and `.env.local`. `--provider` is `polar` (the default), `stripe`, `dodo` or `creem`. Without the token, `errors` holds `billing-access`, with `open billing` as its fix. With it, `next` is `env push`, then `billing sync`.
- **`add email`** adds only env names, `EMAIL_API_KEY`, `EMAIL_FROM` and `EMAIL_WEBHOOK_SECRET`, with `--from` as `EMAIL_FROM`'s value: the templates are packaged. Without the key the fix is `open email`, and sign-in codes keep printing in the dev console. With it, `next` is `env push`, then `email sync`.
- `auth`, `data`, `jobs` and `flags` are on from `init`: `add` only runs their checks. Any other capability gets the env names the Capabilities page lists for it.

**Side effects:** writes project files. **`data`:** `{ capability, state, files, env }`. **Exit codes:** `0` the capability is live or test; `3` it waits on a secret.

## `dev`

Run Convex and Nuxt together, on the dev deployment and the providers' sandboxes. Arguments after `dev` go to `nuxt dev`. It refreshes the managed files and runs the preflight. The first run hands the terminal to `convex dev` for the Convex login, then provisions the new deployment's env as `env push` does. Without a TTY that run exits `3`: sign in, or pass `--anonymous` for an account-free local deployment. It runs until stopped, and prints no envelope.

## `doctor`

Check the project, the deployment and the providers, and print each capability's state above its findings. There is no `info` command: the versions are in the report. `add`, `deploy`, the dev preflight, the DevTools tab and the MCP server render the same engine's result, so they never disagree. A check is one object, `{ id, capability, run, fix? }`, and reads a provider through the provider interface, never its SDK.

| Flag | Effect |
|---|---|
| `--only <capabilities>` | Run only these capabilities' checks, comma-separated |
| `--prod` | Check production, and fail the degradations it cannot run with ([Under `--prod`](#under---prod)) |
| `--fix` | Repair what a check's `fix` can: the managed files, env (never with `--force`), the first administrator at a terminal, the provider settings and `email sync` |

`doctor` fails when the installed package's public functions differ from `backend/api.lock.json`. `--fix` leaves the lock alone: [`upgrade`](#upgrade) rewrites it.

**Side effects:** reads only; `--fix` writes project files, the deployment and provider accounts. **Exit codes:** `0` no capability fails (missing and test allowed); `1` one fails: one of its findings does.

### Capabilities

Each capability reads `live`, `test`, `missing` or `failing`; one on a provider's test mode, or off production, reads `test`. Each finding that warns or fails links its entry on [Diagnostics](/docs/reference/cli/diagnostics). `doctor --json` prints the `data` of [the envelope above](#the-json-envelope), which its [JSON Schema](https://nuxt-backend.dev/schemas/doctor.json) describes:

- **`project`** holds the versions: the range `package.json` asks for, the one installed, and the one the deployment's backend runs.
- **`status`** is `ok` while every capability is live or test, `degraded` once one is missing, `failing` once one fails.
- **`capabilities`** are 0.6's `status --json` capabilities, each with its most pressing finding as `top`, with `docsUrl` renamed `docs` on both and `fixHint` renamed `fix` on `top`.
- **`findings`** are 0.6's `doctor --json` findings, with `fixHint` and `docsUrl` renamed `fix` and `docs`, and `fixable` added: whether `--fix` repairs it. One that fails is in `errors` too.
- **`summary`** is the findings' one-line summary, where 0.6's `status --json` counted the capabilities by state.

### Under `--prod`

Env names say what is set, not to what, so `--prod` also reads `BACKEND_ENVIRONMENT`, on every run whatever `--only` names, since it settles each capability's state, and the origin of `SITE_URL` (compared, never printed), what production reports of its own email, the catalog's production ids, and the live site, unless `SITE_URL` is unset, local or plain HTTP.

## `status`

0.7.0 folds `status` into [`doctor`](#doctor): run `npx nuxt-backend doctor`, and read `data.capabilities` where a script read `status --json`.

## `deploy`

Take production from nothing to a passing `doctor --prod`, the managed files and the data migrations included. A second run changes nothing already right. `--build` runs as the host's build command, and `--sandbox` deploys a demo on the providers' test modes.

**Side effects:** writes production, provider accounts and project files. **`data`:** `{ environment, host, steps, doctor }`. **Exit codes:** `0` production passes `doctor --prod`; `1` a step or `doctor --prod` fails; `3` it stopped at a step only you can take: a sign-in, a live key.

## `upgrade`

Move the app to the version installed. It writes the zero-scaffold files the app lacks and refreshes the managed ones, rewrites `backend/api.lock.json` and prints each function the version adds to your API, runs the package's data migrations, and backfills every workpool. It rewrites none of your code: the [Upgrade page](/docs/ship/releases/upgrade) names each edit. For an app that bills it names `billing resync` next, once the deployment is migrated, and never runs it.

```bash
npx nuxt-backend upgrade --dry-run       # report, write nothing
npx nuxt-backend upgrade                 # files, dev data
npx nuxt-backend upgrade --prod --yes    # production's data
```

`--dry-run` writes nothing and reports what `upgrade` will do (`scaffold`, `api`, `migrations`, `pools`, `erasures`). A real `upgrade` prints the same `data`, with what it did. `--diff [name]` only prints the upstream changes to each ejected file, or to the one named, as `data.ejected`.

```json
{
  "from": "0.6.3",
  "to": "0.7.0",
  "scaffold": { "written": ["backend/backend.ts"], "changes": [] },
  "layout": { "moved": true, "replaced": [], "kept": [], "delete": ["backend/auth.ts"] },
  "api": { "added": [{ "name": "createCheckout", "kind": "action", "domain": "billing" }], "removed": [], "changed": [] },
  "ejected": [],
  "migrations": { "deployment": "dev", "state": "done", "migrations": [] },
  "pools": { "state": "started", "pools": ["workpool"], "failed": [] },
  "erasures": { "state": "rescheduled", "deletions": 3, "due": 1, "retries": 0, "sweeps": ["gift"] }
}
```

- **`from`** is the version your `AGENTS.md` section names, `null` when it names none; **`to`** the one installed.
- **`scaffold`** lists the files written and a line per change, with `diffs` under `--dry-run`; **`layout`** the move from 0.6's file per domain to `backend.ts`, which deletes nothing; **`api`** the functions added to the lock, removed from it and changed; **`ejected`** the ejected files stamped with an older version.
- **`migrations`** is the data migrations, and **`pools`** the workpool backfill.
- **`erasures`** is the account deletions an earlier release scheduled under a function name this one moved, scheduled again: how many (`deletions`), how many of them are past their date and so erased at once (`due`), how many erasures a provider refused are tried again (`retries`), and the gift and referral `sweeps` registered again. It counts accounts and names none. A cancelled deletion stays cancelled, and running `upgrade` again schedules nothing twice.

[Its JSON Schema](https://nuxt-backend.dev/schemas/upgrade.json) describes the envelope:

| `migrations.state` | Means |
|---|---|
| `done` | Every package migration finished. |
| `running` | Started, and still going. |
| `pending` | Not started: a dry run starts none. |
| `none` | This version has no data migration. |
| `skipped` | No dev deployment, no answer from it, or a file could not be written. |
| `needs-push` | The deployment's backend is older than this version. |
| `failed` | A migration stopped on an error (`migrations[].error`). |

| `pools.state` | Means |
|---|---|
| `started` | The backfill started on every pool in `pools`. |
| `none` | No pool has the backfill. |
| `pending` | A dry run: nothing started. |
| `skipped` | The deployment was not reached (`reason`). |
| `failed` | A pool refused it (`failed[]`); the others still started. |

| `erasures.state` | Means |
|---|---|
| `rescheduled` | Every deletion that had lost its call has one again. |
| `none` | None had lost it. |
| `pending` | A dry run: the counts of what it will schedule. |
| `skipped` | The deployment was not reached (`reason`). |
| `needs-push` | The deployment's backend is older than this version, and still carries them out. |
| `failed` | The deployment refused, or production could not be read (`reason`). |

**Side effects:** writes project files and the dev deployment; `--prod --yes` writes production. **Exit codes:** `0` moved; `1` a migration or a backfill failed, an account deletion could not be scheduled again, or production was left unmigrated.

## `env push`

Sync the backend's env from `.env` and `.env.local` onto the deployment. On a dev deployment it also fills the required gaps.

| Flag | Effect |
|---|---|
| `--prod` | Production: no value invented but `BACKEND_ENVIRONMENT`, and missing required env fails |
| `--preview [name]` | The preview deployment of that name, or of the branch the CI build names |
| `--defaults preview\|dev` | The project's env defaults for new deployments of that type |
| `--site-url <url>` | The `SITE_URL` to write, replacing the one set |
| `--force [names]` | Replace values already set: the names given, or every one |

**Side effects:** writes the deployment the flags name. **`data`:** `{ results, missingRequired }`, values never in it.

### Preview deployments

`env push --defaults preview` writes the project's preview defaults once, so every new preview starts with an `AUTH_SECRET`, its `SITE_URL` and `BACKEND_ENVIRONMENT=preview`.

## `env rotate`

Rotate a secret, `<name>`, with no sign-out and no refused webhook: the new value goes in beside the old, both are accepted for a window, then the old one is retired. A webhook secret is rotated at the provider too, through the adapter's `rotateSecret` for `BILLING_WEBHOOK_SECRET`. Where a provider makes one only in its dashboard (Stripe, Dodo, Creem), the command changes nothing, reports a `manual` step and exits `3`. `--retire` (`AUTH_SECRET` only) retires the old value now.

## `billing sync`

Push `billing.catalog.ts` to the provider, archive what the catalog dropped, and write the provider's ids to `billing.generated.ts`. Runs on every provider.

| Flag | Effect |
|---|---|
| `--env <environment>` | The billing environment to write ids for |
| `--dry-run` | Print the plan and write nothing |
| `--webhook` | Create or fix the webhook endpoint |
| `--force` | Update a product the provider changed since |
| `--adopt` | Take over provider products that match the catalog by name |
| `--json` | The plan or its result, as `data` |

**Side effects:** writes provider accounts, project files and the deployment. **Exit codes:** `0` synced, or nothing to do; `1` a product was refused; `4` the provider did not answer.

## `billing check`

Compare the provider's catalog and webhook with `billing.catalog.ts` and `billing.generated.ts`: a missing or changed product, an id the provider does not have, a webhook that misses an event, a capability the provider lacks. It runs doctor's billing checks and `billing sync --dry-run` on whichever provider `BILLING_PROVIDER` names, reads only, and exits `1` when anything differs.

| Flag | Effect |
|---|---|
| `--prod` | Check production's provider environment, deployment and webhook endpoint |
| `--json` | The envelope: `data` holds `environment`, `findings`, `differences` and `webhook` |

A failing finding is an error under its own id, any difference one `billing-differs` whose `fix` is the `billing sync` to run, and a plan that could not be made one `billing-unplanned`. The developer MCP server's `billing_check` tool answers the same envelope.

## `billing reset`

Start the dev deployment's billing over after `BILLING_ACCESS_TOKEN` moved to another account: it clears each billing entity's customer, syncs the catalog, and starts the free plan again. Dev only: `--prod` exits `2`.

## `billing resync`

Rebuild the billing records from the provider: each billing entity's subscriptions, then the entitlements and credit grants they imply. `--entity <id>[,<id>…]` rebuilds only those. The upgrade to 0.7.0 runs it once.

## `email sync`

Create the email topics and the webhook at the email provider, from the code. `--webhook <url>` points the webhook elsewhere.

## `email inbox`

Print the newest messages the dev deployment sent to `<address>`, such as a sign-in code. It reads only, and refuses production and preview deployments. **`data`:** `{ address, messages, code }`.

## `inbox`

0.7.0 moves `inbox` under `email`: run [`npx nuxt-backend email inbox <address>`](#email-inbox).

## `access admit`

Let addresses sign up while the app is closed: an invitation for each `<email>`, as the administrator's Access tab gives one, and no email sent. `--label` names them on the tab, and `--days` sets how long they admit (30 by default).

## `eject`

Copy a part into the app to own it, stamped with its version: a component, `page:<key>` or `email:<name>` ([Eject a part, page or email](/docs/build/ui/customize/eject)). `eject api` rewrites the re-export in `backend.ts` into the explicit function list, so an upgrade adds none to your API until you add its name. `--list` prints every target, and `--force` overwrites a file in the way.

## `analyze`

Measure the Convex bundle and the Nuxt client and server bundles, with the share the package and your code take in each. `--only <convex|nuxt>` measures one half, and `--max-convex`, `--max-client` and `--max-server` exit `1` above a size. It reads only.

## `open`

Open a dashboard in the browser: `convex` (the default), `vercel`, `billing` or `email`. `billing` and `email` open the app's provider, on its sandbox; `--prod` opens production's side. Where it would not prompt, or with `--json`, it only prints the URL. It is the `fix` of most errors that exit `3`. **`data`:** `{ target, url, opened }`.

## `mcp`

Run the developer MCP server over stdio: a few tools over `doctor`'s engine, each returning its command's `--json`. [`init`](#init) writes it into `.mcp.json`.

- **Read:** `doctor`, `upgrade_plan` (`upgrade --dry-run`), `capabilities`, `billing_check`, `inbox` and `docs` (search, read a page).
- **Write:** `fix` (`doctor --fix`), `upgrade` and `env_push`. Each takes `dry_run`, true by default, and writes only with `dry_run: false` and `confirm: true`.

Every tool carries the protocol's read-only and destructive annotations. `--prod` reads production, and lists no tool that writes.

## Not here

- **No `listen`.** A Convex dev deployment has a public URL, so a provider's webhooks reach it directly.
- **No `logs`.** Use `npx convex logs`; a finding prints the exact command.
- **No `env pull`.** Values are never read back from a deployment.
- **No shell completions.** `--help` lists every command.
- **No telemetry.** The CLI sends none.
