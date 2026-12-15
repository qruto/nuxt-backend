---
title: Functions and access
description: "The 0.7.0 backend contract: every packaged function under api.backend, one policy type with five access words, the strict impersonation rule, validators on every function, errors typed by their code, and the naming rules with each renamed function."
kind: reference
source: package.json
status: changing
changedBy: B2
navigation:
  title: Functions and access
  icon: i-lucide-blocks
---

The Convex side of the package is one file, `backend/backend.ts`: a star export that deploys every packaged function, and one call, `defineBackend`, that configures them ([Project files](/docs/reference/configuration/project-files)). This page says where a function is, who may call it, what it checks, how it refuses and how it is named.

## One namespace

The file is the namespace, so a packaged function has one path, whatever its domain:

| From | Path |
|---|---|
| The client and your own functions | `api.backend.<name>` |
| Your backend code, and the package's own schedules | `internal.backend.<name>` |
| A terminal | `npx convex run backend:<name>` |

0.6's per-domain paths are gone: `api.billing.getPricing` and `api.admin.listUsers` are `api.backend.getPricing` and `api.backend.listAdminUsers`. A name is unique across the package, which its build enforces, and keeps its domain's word: `getBilling`, `getPricing`, `createCheckout`, `changePlan`, `cancelSubscription`.

## The options

`defineBackend(options?)` is one plain call: no type argument, no `components`, no builders. With no options it runs the core domains on their defaults. Billing, AI and referrals run once their key is there. Left out, they are still in `backend`'s type, and using one throws `unavailable`, reason `unconfigured`, with the key it needs.

| Key | What it takes |
|---|---|
| `hooks` | Every callback the package calls after something happened, by name: `'user:created'`, `'billing:event'`. A callback that decides, such as `canSignIn` or `canGift`, stays its domain's option ([Hooks](/docs/reference/backend/hooks)) |
| `limits` | Your limit definitions, merged over the defaults. A `user` or `member` write spends `write`; a function picks another with `limit: '<name>'`, or none with `limit: false` |
| `auth`, `billing`, `email`, `ai`, `flags` and each other domain | Its 0.6 `setup<Domain>` options, without the dependencies and the callbacks |
| `builders` | Only query, mutation and action builders of your own |

## Access tiers

Every function, the package's and yours, has exactly one policy. One vocabulary names it everywhere: the policy's `access`, your builders and the security tests use the same five words.

| `access` | Who may call | Your builder | 0.6 |
|---|---|---|---|
| `'public'` | Anyone, signed in or not | Convex's own | Public functions |
| `'user'` | A signed-in person | `user` | `authed` |
| `'member'` | A member of the active workspace | `member` | `workspace` |
| `'admin'` | A person with the `admin` role | `admin` | `admin` |
| `'internal'` | The package, your backend code and `npx convex run` | Convex's own | Internal functions |

A policy is one type, `Policy` (0.6's `CallerRule`), a union discriminated on `access`:

```ts
type Policy<Kind extends 'query' | 'mutation' | 'action' = 'mutation'> =
  | { access: 'public' | 'internal' }
  | ({ access: 'user', entity?: 'read' | 'manage', feature?: string } & Guards<Kind>)
  | ({ access: 'member', roles?: readonly string[], feature?: string } & Guards<Kind>)
  | ({ access: 'admin' } & Guards<Kind>)

type Guards<Kind> = { sensitive?: true }
  & (Kind extends 'query' ? unknown : { recentSignIn?: true | number })
```

- **`roles`**, with `'member'` only: the workspace roles that may call.
- **`entity`**, with `'user'` only: the call acts for the billing entity, the person or the active workspace, and takes anyone in it (`'read'`) or someone who manages its billing (`'manage'`). Billing's functions set it.
- **`feature`**: a feature the caller's plan must include. Without it the call is refused as `feature_required`.
- **`sensitive`**: a sensitive action, refused while an administrator impersonates and limited by its row in `SENSITIVE_ACTIONS`.
- **`recentSignIn`**, on a mutation or an action only: `true` takes a sign-in from the last ten minutes (`RECENT_SIGN_IN_TTL`), a number from the last that many milliseconds. An older one is refused as `reauthentication_required`, which `useReauthentication` answers. A query is not rerun as time passes, so its policy has no such field.

Your own functions get a policy from the builder that makes them. A function declares the rest (`roles`, `feature`, `recentSignIn`, `sensitive`) beside its `args` and `handler`, which replaces 0.6's `withRole` and `withFeature`:

```ts [backend/notes.ts]
import { v } from 'convex/values'
import { user } from './backend'

export const deleteAllNotes = user.mutation({
  recentSignIn: true,
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    // ...
    return null
  },
})
```

Import a builder from `./backend` as a value: the import is what loads your options, and a builder called without them throws an error that says so.

### Impersonation

One rule, the strictest 0.6 had: while an administrator impersonates a person, every `'admin'` policy refuses, and so does every `sensitive` and `recentSignIn` one, as `forbidden`, reason `impersonating`. Everything else runs as the person, and its row on the activity trail records both: the person as `actorId`, and the administrator behind the session as `impersonatorId` ([Activity trail](/docs/build/auth/admin/audit-log)). A function no longer chooses: the `impersonation` field is gone.

## Validation

Every function declares `args` and `returns`. The package builds its own with one internal builder that requires both, and a `policy`, by type, so each checks its arguments before it runs, returns only what its validator names and has one policy. Lint refuses Convex's untyped builders anywhere else in the package ([Security guarantees](/docs/ship/security/invariants#what-is-guaranteed), `S1` to `S3`).

The star deploys every function, whatever you configured. A function of a domain you left out of `defineBackend` answers [`unavailable`](/docs/reference/backend/errors#unavailable), reason `not_configured`, instead of being absent, and `backend/api.lock.json` still lists it.

## The administrator's functions

An administrator's function is found by its `'admin'` policy, not by a file: there is no `admin.ts`, and guarantee `S5` is tested on the policy. An administrator's read is `getAdmin<Noun>` or `listAdmin<Nouns>`, named like the `useAdmin<Noun>` composables ([Composable conventions](/docs/reference/nuxt/conventions#names)), so it never shares a name with a person's own read: `getBilling` and `getAdminBilling`, `listActivity` and `listAdminActivity`.

| 0.6, under `api.` | 0.7, under `api.backend.` |
|---|---|
| `admin.listUsers`, `admin.getUser` | `listAdminUsers`, `getAdminUser` |
| `admin.listWorkspaces`, `admin.getWorkspace` | `listAdminWorkspaces`, `getAdminWorkspace` |
| `admin.getFunnel`, `admin.getReports` | `getAdminFunnel`, `getAdminReports` |
| `billing.getBillingConsole`, `billing.getRevenue` | `getAdminBilling`, `getAdminRevenue` |
| `audit.listAllActivity` | `listAdminActivity` |
| `webhooks.getWebhookDeliveries`, `webhooks.replayWebhookDelivery` | `listAdminWebhooks`, `replayWebhook` |
| `email.getAnnouncementsConsole`, `email.getInboxConsole`, `email.getSuppressions` | `getAdminAnnouncements`, `getAdminInbox`, `listAdminSuppressions` |
| `ai.getCosts`, `ai.listModerationFlags` | `getAdminCosts`, `listAdminModerationFlags` |
| `flags.listFlags` | `listAdminFlags` |
| `access.getAccessConsole` | `getAdminAccess` |
| `waitlist.getWaitlistConsole`, `waitlist.getWaitlistCaps` | `getAdminWaitlist`, `getAdminWaitlistCaps` |
| `referrals.getReferralConsole` | `getAdminReferrals` |

An administrator's other writes keep their names, such as `refundOrder`, `setFlag`, `admitWaitlist` and `publishAnnouncement`. The internal `setUserRole` makes the first administrator: `npx convex run backend:setUserRole '{"email":"you@example.com","role":"admin"}'`.

## Naming rules

- **A query is `get<Thing>` or `list<Things>`.** One record or a summary is `get`, a list is `list`: `getOrders` becomes `listOrders`. One list with a filter replaces two names: `listGifts({ direction })`.
- **A write is a verb and a noun, the billing provider interface's where there is one:** `createCheckout`, `createPortal`, `changePlan`, `cancelPlanChange`, `cancelSubscription`.
- **What the package calls itself is `run<Job>`, `sync<Thing>` or `on<Event>`,** and internal: `runErasure`, `runDelivery`.
- **An administrator's read is `getAdmin<Noun>` or `listAdmin<Nouns>`,** as above.

### Renamed functions

Every function's path becomes `api.backend.<name>`. Beside the administrator's functions above, these change name too:

| 0.6 | 0.7 |
|---|---|
| `api.billing.generateCheckoutLink` | `createCheckout`, which takes a catalog key and returns the open checkout on a second call |
| `api.billing.giftCheckout` | `createGiftCheckout` |
| `api.billing.generateCustomerPortalUrl` | `createPortal` |
| `api.billing.updateSubscription` | `changePlan`, which takes a catalog key |
| `api.billing.cancelPendingChange` | `cancelPlanChange` |
| `api.billing.getOrders` | `listOrders` |
| `api.billing.getUsageHistory` | `listUsageEvents`, which reads the credit ledger on every provider |
| `api.billing.getReceivedGifts`, `getSentGifts` | `listGifts({ direction: 'received' \| 'sent' })` |
| `api.billing.getConfiguredProducts`, `listAllSubscriptions`, `getCurrentSubscription`, `getBillingAccess` | `getBilling`: one query for the plan, the subscriptions, the access and the provider's capabilities |
| `api.email.getAnnouncements` | `listAnnouncements` |
| `api.waitlist.waitlistStatus` | `getWaitlistStatus` |
| `api.referrals.previewReferral` | `getReferralPreview` |
| `api.referrals.getReferralCode` | `ensureReferralCode` |

Two internal functions follow the `run<Job>` rule: `account.eraseAccountData` becomes `runErasure`, and `notifications.deliverNotification` becomes `runDelivery`. Three go: `billing.syncProducts`, with the products table, and `flags.exposeExperiment` and `flags.getExperiments`, with A/B experiments. The [rename map](/docs/ship/releases/upgrade) carries every one.

## Errors

A refusal is a `BackendError`, `{ code, data, message }`. It is a union with one member per code, so narrowing on `code` gives that code's fields in `data`:

```ts
const error = getBackendError(caught)

if (error?.code === 'rate_limited') retryIn(error.data.retryAfter) // milliseconds
if (error?.code === 'insufficient_credits') offerTopUp(error.data.need - error.data.balance)
```

Branch on `code`, never on `message`. 0.6's `BackendErrorArgs` and `BackendErrorPayload` are no longer exported. [Errors](/docs/reference/backend/errors) lists every code with its fields and reasons.

## Convex Auth

0.7.0 removes the `convex-auth` mode. The package has one feature set, and the mode delivered sign-in only, with passwords and magic links, which the package does not offer. So the `auth` module option, the `auth-provider` finding, `examples/convex-auth` and the Convex Auth page go. An app on that mode uses nuxt-convex-module's Convex Auth integration directly ([Upgrade](/docs/ship/releases/upgrade#the-module-drops-auth-and-authroute-moves-into-pages)).
