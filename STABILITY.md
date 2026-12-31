# Stability

What a version number of `nuxt-backend` promises, which parts may still move, and how upstream releases become releases here.

## The 0.x line

Every capability the package is designed to ship is in it, and covered by the test suite. It has not carried much production traffic yet. `1.0` is the same promise after production use: it needs no new features, only the miles.

- **A patch release** (`0.8.x`) never changes a public name or what it does, except to fix a bug.
- **A minor release** (`0.9`, `0.10`) may rename, change or remove one. The old name goes at once, so the package stays small. The changelog names each change and what to write instead, and the [Upgrade page](https://nuxt-backend.dev/docs/operate/releases/upgrade) has the steps.
- **Stored data** is kept from `0.9` on. A later release that stores something in another way moves the rows `0.9` wrote, and the changelog says how. `0.9` itself is a clean start: it doesn't move what `0.8` stored.
- **From `1.0`**, patch and minor releases only add. A removal goes through the [deprecation cycle](#deprecation) and waits for a major.

## What is public

Every public name is in one generated file, [`surface.json`](./skills/nuxt-backend/references/surface.json), written from the code by `pnpm generate`. Tests hold the exports, the module's names, the diagnostics and the variables to it or to a frozen list of their own. The pages below say what each name does.

| Surface | Listed on |
|---|---|
| Import paths, with every value and type they export | [Package entrypoints](https://nuxt-backend.dev/docs/reference/entrypoints) |
| The options of `defineBackend`, and what it returns | [Project files](https://nuxt-backend.dev/docs/reference/configuration/project-files) |
| The packaged functions, `api.backend.<name>`, and who may call each | [Functions and access](https://nuxt-backend.dev/docs/reference/backend) |
| Composables, with their options and what they return | [Composables](https://nuxt-backend.dev/docs/reference/nuxt/composables) |
| Components, with their props, slots, events and `data-*` hooks | [Components](https://nuxt-backend.dev/docs/reference/components) |
| Parts, the pieces an app replaces by name | [Parts](https://nuxt-backend.dev/docs/reference/components/parts) |
| Server imports, middleware, page meta, runtime hooks and the `#backend/*` aliases | [The Nuxt app](https://nuxt-backend.dev/docs/reference/nuxt) |
| Module options and page keys | [Module options](https://nuxt-backend.dev/docs/reference/configuration/module-options) |
| The keys of `appConfig.backend` | [App config](https://nuxt-backend.dev/docs/reference/configuration/app-config) |
| Label keys and their `{params}` | [Labels](https://nuxt-backend.dev/docs/reference/configuration/labels) |
| Stylesheet tokens, `--bk-*` | [Theme tokens](https://nuxt-backend.dev/docs/reference/components/theme-tokens) |
| Environment variables | [Environment variables](https://nuxt-backend.dev/docs/reference/configuration/environment-variables) |
| CLI commands and flags | [CLI](https://nuxt-backend.dev/docs/reference/cli) |
| Finding ids of `doctor` | [Diagnostics](https://nuxt-backend.dev/docs/reference/cli/diagnostics) |
| Error codes, their fields and reasons | [Errors](https://nuxt-backend.dev/docs/reference/backend/errors) |
| Event kinds and their data | [Events](https://nuxt-backend.dev/docs/reference/backend/events) |
| The `hooks` of `defineBackend`, with their guarantees | [Hooks](https://nuxt-backend.dev/docs/reference/backend/hooks) |
| HTTP routes | [HTTP routes](https://nuxt-backend.dev/docs/reference/backend/http-routes) |

Anything tagged `@internal` in the source is left out of the published types and is not public.

Public names are neutral: none says the billing or the email provider. Those two appear only in prose, and in the component names of `convex.config.ts`.

## What each part keeps

### The backend

| Part | Kept outside the deprecation cycle | A minor release may |
|---|---|---|
| Who may call a function | The access it asks for, with roles and memberships read fresh | Refuse a caller it let through before. It never lets in one it refused |
| [Sensitive actions](https://nuxt-backend.dev/docs/build/auth/access/step-up#which-actions-ask) | Which actions ask for a recent sign-in, and the ten-minute window | Add an action |
| [Impersonation](https://nuxt-backend.dev/docs/build/auth/admin) | It ends after thirty minutes at most, and never opens an administrator's account | Shorten it |
| Errors | Codes, their fields, their reasons and their HTTP status | Add one. The English sentences may change at any time |
| [Events](https://nuxt-backend.dev/docs/reference/backend/events) | Kinds, their data, who reads each, and the `app.` names an app's own kinds use | Add a kind, a field or a channel |
| [Limits and retention](https://nuxt-backend.dev/docs/reference/backend/limits) | The names of the limits. What you set always wins | Change a default or a window, and say so in the changelog |
| Sign-in codes | An email that carries one leaves no record | Nothing |
| [Account data](https://nuxt-backend.dev/docs/build/auth/accounts/data) | Export, the waiting time before a deletion, and an erasure that covers every registered table | Add a table |
| [Consents](https://nuxt-backend.dev/docs/build/auth/accounts/consents) | A decision is a row that is never overwritten | Add a source or a purpose |
| [Launch phases](https://nuxt-backend.dev/docs/build/growth/launch) and the [waitlist](https://nuxt-backend.dev/docs/build/growth/launch/waitlist) | Phases, statuses, and the links already sent | Add a status |
| [Referrals](https://nuxt-backend.dev/docs/build/growth/offers/referrals) | States, reasons, the links, and the shortest hold of 19 days | Add a state or a reason |
| [Flags](https://nuxt-backend.dev/docs/operate/flags) | How a flag is evaluated, and the side of a rollout an account is on | Add a flag of its own, named `pause_<service>` or `backend_<name>` |
| [Catalog sync](https://nuxt-backend.dev/docs/build/billing/catalog) | It never removes a benefit of your own, and ends a discount only when the catalog retires it | Add what it writes |
| [Feature gates](https://nuxt-backend.dev/docs/build/billing/subscriptions/feature-gating) | A feature matches by its key or its benefit id, and nothing else | Nothing |
| Checkout metadata | The keys the package reserves, which a page can't set | Reserve another |

### The Nuxt app

- **Composables** follow the [conventions](https://nuxt-backend.dev/docs/reference/nuxt/conventions): the subject first, then one options object; `isLoading` for a read and `isPending` for an action; reads that never throw and actions that reject.
- **Components** follow the [component contract](https://nuxt-backend.dev/docs/reference/components#the-component-contract). A minor release may add a slot, an event or a hook value. The outermost element of each component and the `<main>` of each page carry `data-backend`. The rest of the markup may change.
- **A new token** of the stylesheet is unset by default, so the components look as they did.
- **Label keys** are stable, the `email` group included. To pin a sentence, override its key: the English wording may change in any release. The keys of an experimental component follow that component.
- **Module options** are `chunkRecovery`, `css`, `devtools`, `installable`, `pages`, `redirects` and `url`.
- **The base module's names** (`useQuery`, `useMutation`, `<Authenticated>`) are `nuxt-convex-module`'s and follow its own policy. Its names that say a provider are hidden from auto-imports. Each still works with an explicit import.

### The project's files

`backend.ts` is yours, and no release rewrites it. The managed files change only through `init` and `doctor --fix` ([Project files](https://nuxt-backend.dev/docs/reference/configuration/project-files)). A release that needs another component adds it in a minor: `doctor` reports what a project lacks, and `doctor --fix` adds it. Name a component you leave out on purpose in a `// nuxt-backend-unmounted: <name>` comment of `convex.config.ts`.

### The CLI and diagnostics

- **`--json`** prints [one envelope](https://nuxt-backend.dev/docs/reference/cli#the-json-envelope) on every command. Its fields are kept, and so is the `data` of each command, described by the JSON Schema its `schema` field names. Finding ids, capabilities and states are kept too. Titles, messages and fixes are wording.
- **[Exit codes](https://nuxt-backend.dev/docs/reference/cli#exit-codes)** keep their meaning.
- **A finding** never moves to another capability, and a capability is only ever added.
- **A command** never gains a side effect in a patch release. `--help` ends with the effects each one has.
- **`BACKEND_ENVIRONMENT`** takes `development`, `preview`, `sandbox` or `production`, and what each decides is kept. The platforms' own variables, such as `CONVEX_*`, `VERCEL_*` and `SENTRY_*`, are read as they are and not covered.

### For coding agents

- **The skills** keep their names, since `init` copies them into an app and agents load them by name. Their prose is wording.
- **The data file** beside the core skill, `surface.json`, keeps its shape.
- **The addresses** are kept: the file at `https://nuxt-backend.dev/.well-known/skills/nuxt-backend/references/surface.json`, and the docs server at `https://mcp.nuxt-backend.dev/mcp` with the names of its tools.

## The experimental tier

These are tagged `@experimental` in the source and the API reference. At `1.0` each one either joins the promise or keeps its tag. One that keeps it may still change in a minor release, without the deprecation cycle.

- `reportError`, `withReporting`, `checkIn`, `withCheckIn` — error reports and cron check-ins from an app's own actions, in `nuxt-backend/server`. Their options follow the monitoring service's. The tags of a report and the health routes are stable.
- `nuxt-backend/ai` — everything it exports and the `ai` key of `defineBackend`: metered calls and streams, the job queue, chat threads, knowledge search, moderation and content safety, and the packaged functions behind them.
- `useAiStream` — with `nuxt-backend/ai`.
- `useJob` — with the job queue.
- `useChat` — with chat threads, which follow the Agent component's shapes before its 1.0.
- `defineBackend({ presence })`, `backend.presence` — who is in a room, with `listRoomMembers`, `sendHeartbeat` and `leaveRoom`, on Convex's presence component before its 1.0.
- `useRoomPresence` — with the `presence` key.
- `useWorkflowStatus` — follows the status of the workflow component before its 1.0.
- `useAdminInbox` — the support inbox and its tab in the admin console, which follow the email provider's Inboxes, new in October 2026.
- `useSandboxInbox` — the dev inbox, with its function and the `email inbox` command: how far back it reads, how many bodies it fetches and the code it extracts.
- `EmailPreview`, `forceColorScheme` — the sample emails of the DevTools Email tab, in `nuxt-backend/email`.
- `useGiftForm`, `GiftForm` — the gift form: its fields, the address it reads the choice from, and what sending resolves with.
- `CatalogPlan.gift`, `Plan.gift` — a plan sold as a gift: its lengths, its prices, and how its end reads beside a paid plan.
- `CatalogQuota`, `Catalog.quotas`, `CatalogPlan.quotas`, `CatalogIds.quotas`, `billing.getQuota`, `billing.requireQuota`, `billing.releaseQuota`, `Quota`, `useFeatures().quotas`, `useFeatures().quota()`, `useFeatures().remaining()`, `Plan.quotas`, `Pricing.quotas`, `usePricing().quotas`, `<Gate quota>`, `quota_exceeded` — plan quotas: whether one counts claims or rows, and how a downgrade below what is held reads.
- `BILLING_CAPABILITIES`, `BillingHttpError`, `BillingUnsupportedError` — selling through Stripe, Dodo or Creem (`BILLING_PROVIDER`), products written by `billing sync` included. They follow the three providers' APIs. A call a provider can't make is refused as `unavailable`, reason `provider_unsupported`.
- `DIGITAL_CONSENT`, `DIGITAL_CONTENT_CONSENT` and `PLAN_CONSENT`, with the `digitalConsent` option of a checkout — a buyer's consent to get credits, digital content or a plan at once. The texts, their versions and the record kept with the order may change.
- `nuxt-backend/test-utils` — the backend mock and `renderEmail`, which answer the way the auth and billing flows answer today.
- `backendTest`, `asUser`, `seedWorkspace` — the test app of `nuxt-backend/test`, with the rest of that path but its default export, the `backend` component's own `register`, `schema` and `modules`:
  - helpers: `upload`, `fileExists`, `drain`, `stubStorage`, `stubBilling`, `seedBilling`, `seedCredits`
  - test inputs: `fixtures`
  - types: `BackendTest`, `BackendTestOptions`, `DrainOptions`, `StubBillingOptions`, `StubStorageOptions`, `TestBilling`, `TestUploadOptions`, `TestUser`, `TestUserOptions`

## Deprecation

From `1.0`, a public name is never removed in the release that replaces it. It is marked `@deprecated`, naming its replacement, and both names work until the next major, whose changelog names the removal. Configuration keys, aliases and the names the module registers follow the same cycle. Before `1.0` there is no such cycle: a minor release removes the old name.

## Upstream versions

`nuxt-backend` builds on `nuxt-convex-module`, Better Auth and the `@convex-dev/*` components. Most are before their 1.0 and ship breaking changes in minor releases. This is how their versions become ours:

- **A breaking change in a `better-auth` or `@convex-dev/*` minor** that an app of yours can notice is a major here. On the 0.x line it is a minor, announced as breaking. Until then the dependency ranges stay on the last compatible line.
- **Any other upstream update** is a patch here.
- **A major of Nuxt or Convex** is a major here. A major of an optional peer is a minor here.

A test keeps the declared ranges honest against the installed versions and against what the upstream packages ask of each other. [Ecosystem](https://nuxt-backend.dev/docs/reference/ecosystem) lists every upstream package.

## Supported versions

Nuxt `^4.7.0` and Node `>=24.11.0`. Nuxt 5 is not supported yet: the package's server code doesn't run on its Nitro 3.

`vue` and `convex` are required. Every other peer is optional, and needed only for what its row says. Without it, the package imports nothing of it.

| Package | Range | Needed by |
|---|---|---|
| `vue` | `^3.5.41` | every app |
| `convex` | `>=1.49.0 <2` | every app |
| `convex-test` | `>=0.0.69` | `nuxt-backend/test` |
| `eslint` | `^9.0.0 \|\| ^10.0.0` | `nuxt-backend/eslint` |
| `@convex-dev/eslint-plugin` | `^5.0.0` | `nuxt-backend/eslint` |
| `@convex-dev/crons` | `^0.2.3` | jobs an app schedules at runtime |
| `botid` | `^1.5.11` | the bot check on Vercel |
| `heic-to` | `^1.6.7` | opening a HEIC photo in a browser that can't, all but Safari. It loads only when one arrives. Its license is LGPL-3.0 |
| `@sentry/nuxt` | `^11.10.0` | error reports and traces, once a DSN is set |
| `ai` | `^7.0.129` | a model named in `nuxt-backend/ai`. Its model types are the SDK's own, so without it they read as `any` under `skipLibCheck`, the default of Nuxt and Convex |
| `@convex-dev/ai-sdk-provider` | `^0.3.0` | models through the Convex AI Gateway. Without it, calls go to the Vercel AI Gateway |
| `@modelcontextprotocol/sdk` | `^1.32.1` | `npx nuxt-backend mcp`, which `init` adds for you |
| `@convex-dev/bundle-analyzer` | `0.1.2` | the Convex half of `npx nuxt-backend analyze`. Pinned, since it is in alpha |
| `@convex-dev/agent` | `^0.7.8` | chat threads |
| `@convex-dev/presence` | `^0.4.0` | presence |
| `@convex-dev/rag` | `^0.7.8` | knowledge search |

`convex`'s floor is the highest one a bundled package asks for. The Backend tab works with Nuxt DevTools 4.x. Every week CI installs the packed package into the starter and the examples with the newest Nuxt and Convex, builds them, and serves a page from each.

## Not covered

- **Wording**: the module's warnings, `doctor`'s messages, the deployment's log lines and the CLI's output. Each log line starts with a code ([Log codes](https://nuxt-backend.dev/docs/reference/backend/log-codes)).
- **The DevTools panel**: its interface and what it reads from the page.
- **Emails' markup**: the layout and its colours. A test that pins an email renders it with `renderEmail`.
- **Files**: the layout of `dist/` beyond the `exports` map, what is behind `#backend/runtime`, and the names of generated templates. An ejected file imports from there, and `npx nuxt-backend eject --diff` shows what changed.
- **Templates and examples**: they follow the newest release, and an app made from one is yours from then on.
- **The docs site**, and the format of the generated API reference.
