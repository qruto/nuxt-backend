---
title: Functions and access
description: "The packaged functions under api.backend, the options of defineBackend, who may call each function, what every function checks, how it refuses, and how the functions are named."
kind: reference
source: src/convex/core/policy.ts
api: /docs/reference/api/server
related:
  - /docs/build/auth/access
  - /docs/ship/security/access
  - /docs/reference/configuration/project-files
navigation:
  title: Functions and access
  icon: i-pixelarticons-cloud-server
---

One file, `backend/backend.ts`, holds the whole backend: a star export that deploys every packaged function, and one call, `defineBackend`, that sets them up ([Project files](/docs/reference/configuration/project-files)).

## One namespace

A packaged function has one path, whatever it is about:

| From | Path |
|---|---|
| A page, or a function of yours | `api.backend.<name>` |
| Your backend code, for an internal function | `internal.backend.<name>` |
| A terminal | `npx convex run backend:<name>` |

[`nuxt-backend/api`](/docs/reference/api/api) lists every function. `backend/api.lock.json` in your app lists the ones a browser can call, with who may call each.

## The options

`defineBackend(options?)` is one plain call. With no options you get sign-in, accounts, the admin console, email, notifications, files, flags and open sign-up.

| Key | What it sets |
|---|---|
| `paths`, `brand`, `labels` | Generated from `nuxt.config` and `app.config`. Spread them in with `...config`. |
| `hooks` | What runs after something happened, such as `'user:created'` or `'billing:event'` ([Hooks](/docs/reference/backend/hooks)) |
| `limits` | Your rate limits, by name, beside the defaults ([Limits](/docs/reference/backend/limits)) |
| `auth`, `account`, `admin`, `access` | Sign-in, account data, the console, launch phases ([Auth](/docs/build/auth), [Growth](/docs/build/growth/launch)) |
| `email`, `notifications` | Templates, topics, the theme, and which events notify ([Email](/docs/build/email)) |
| `events`, `flags`, `storage` | The activity trail, your flags, and what an upload may be ([Files](/docs/build/data/files)) |
| `permissions`, `apiKeys` | What programs may be allowed to do, and the keys that let them in. `apiKeys` needs `permissions` beside it ([API keys](/docs/build/data/api)). |
| `billing` | Plans and credits. Without it there is no billing ([Billing](/docs/build/billing)). |
| `ai`, `referrals` | Need `billing` beside them ([AI](/docs/build/ai), [Referrals](/docs/build/growth/offers/referrals)) |
| `permissions`, `agents` | What an AI assistant may be allowed to do, and that people can connect one. Your endpoints with `tool` are its tools ([AI assistants](/docs/build/auth/accounts/assistants)). |
| `routes` | Where the webhooks and the AI stream mount ([HTTP routes](/docs/reference/backend/http-routes)) |
| `builders` | Query, mutation and action builders of your own, for triggers or a context of yours |

The star deploys every function, even of a part you didn't turn on. Such a function refuses with [`unavailable`](/docs/reference/backend/errors#unavailable), reason `unconfigured`, and so does `backend.billing`, `backend.ai` or `backend.referrals` in your own code.

A limit or a flag that isn't valid, or `ai` without `billing`, makes the push fail with an error that says what is wrong.

## Access tiers

Every function has exactly one access level. The package, your builders and the security tests use the same five words:

| `access` | Who may call | Your builder |
|---|---|---|
| `'public'` | Anyone, signed in or not | Convex's own `query`, `mutation`, `action` |
| `'user'` | A signed-in person | `user` |
| `'member'` | A member of the active workspace | `member` |
| `'admin'` | An administrator of the app | `admin` |
| `'internal'` | The package, your backend code and `npx convex run` | Convex's own `internalQuery`, `internalMutation`, `internalAction` |

A fifth builder, `key`, is for programs instead of people. What it makes is no function but an [endpoint of your API](/docs/build/data/api/endpoints), which no browser session can call.

A function may ask for more than its level:

| Field | On | What it asks |
|---|---|---|
| `roles` | `'member'` | One of these workspace roles |
| `entity` | `'user'` | Set by the package on billing functions: `'read'` for anyone in the workspace that pays, `'manage'` for someone who manages its billing |
| `feature` | `'user'`, `'member'` | A feature of the caller's plan, else `feature_required` |
| `sensitive` | any | The person themselves, never an administrator on a visit |
| `recentSignIn` | a mutation or an action | A recent sign-in, else `reauthentication_required`. `true` means the last ten minutes, and a number that many milliseconds |

In a function of yours these sit beside `args`, with `limit` for the rate limit it counts against ([Protect backend functions](/docs/build/auth/access#ask-more-of-one-function)). A query can't take `recentSignIn`: it doesn't run again as time passes.

Import a builder from `./backend` as a value. That import loads your options, and a builder called without them throws an error that says so.

### Impersonation

While an administrator visits an account, every `'admin'` function refuses, and so does every `sensitive` or `recentSignIn` one, as `forbidden`, reason `impersonating`. Everything else runs as the person. The activity trail records both: the person as `actorId` and the administrator as `impersonatorId` ([Audit log](/docs/build/auth/admin/audit-log)).

## Validation

Every function declares `args` and `returns`. Convex checks the arguments before the function runs, and the answer before it leaves. The package's functions can't be built without both and an access level, and neither can yours from `user`, `member` and `admin`, which require `returns` by type ([Guarantees](/docs/ship/security/guarantees#what-is-guaranteed), `S1` to `S3`).

## The administrator's functions

An administrator's function has the `'admin'` level. It refuses anyone else as `forbidden`, and reads the role again on each call. A function that writes also asks for a recent sign-in. In `api.lock.json`, the access of all of them starts with `admin`.

The internal `setUserRole` makes the first administrator:

```bash
npx convex run backend:setUserRole '{"email":"you@example.com","role":"admin"}'
```

## Naming rules

- **A query** is `get<Thing>` for one record or a summary, and `list<Things>` for a list.
- **A write** is a verb and a noun: `createCheckout`, `changePlan`, `cancelSubscription`.
- **What the package calls itself** is internal, and most often `run<Job>` or `sync<Thing>`.

A name is unique across the package.

## Errors

A refusal has a `code`, the fields of that code in `data`, and a `message`. Checking `code` tells TypeScript which fields there are:

```ts
const error = getBackendError(caught)

if (error?.code === 'rate_limited') retryIn(error.data.retryAfter) // milliseconds
if (error?.code === 'insufficient_credits') offerTopUp(error.data.need - error.data.balance)
```

Decide by `code`, never by `message`, whose wording may change. [Errors](/docs/reference/backend/errors) lists every code with its fields and reasons.
