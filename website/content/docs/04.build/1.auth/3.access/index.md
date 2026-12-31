---
title: Control access
description: "Decide who may open a page and who may call a backend function. Covers the user, member and admin builders, every option a function can ask for, app-wide roles, workspace permissions, and where to check each one."
kind: how-to
capability: auth
source: src/convex/core/functions.ts
navigation:
  title: Access and roles
  icon: i-pixelarticons-lock
---

You control access in two places. A page says who may open it, and a backend function says who may call it:

```vue [app/pages/studio.vue]
<script setup lang="ts">
definePageMeta({ auth: { permission: 'billing:manage' } })
</script>
```

```ts [backend/studio.ts]
import { v } from 'convex/values'
import { member } from './backend'

export const overview = member.query({
  permission: 'billing:manage',
  args: {},
  returns: v.object({ workspace: v.string() }),
  handler: async ctx => ({ workspace: ctx.workspace.name }),
})
```

**The function is the one that protects your data.** Anyone can call a public function without opening your page. The page rule only saves people from a screen they can't use. Write both.

Four things can decide what a person may do:

- **Who they are:** signed in, and not banned.
- **Their app-wide role:** `user`, `admin`, or one of yours.
- **Their workspace:** whether they belong to it, what [their role in it](/docs/build/auth/access/roles) allows, and what its plan includes.
- **How recently they signed in:** a few sensitive actions ask people to [confirm it's them](/docs/build/auth/access/step-up).

[Protect pages and routes](/docs/build/auth/access/pages) has every page rule. To show or hide part of a page, use [`<Gate>`](/docs/build/ui/app-shell#show-parts-of-a-page-to-the-right-people).

## Protect backend functions

Instead of Convex's own `query` and `mutation`, build your functions with `user`, `member` or `admin`. Each one checks the caller before your code runs:

```ts [backend/studio.ts]
import { v } from 'convex/values'
import { user } from './backend'

export const greeting = user.query({
  args: {},
  returns: v.string(),
  handler: async ctx => `Signed in as ${ctx.user.email}`,
})
```

They come from `backend/backend.ts`, which every new app has. Each builder offers `query`, `mutation` and `action`. `returns` is required: Convex checks every answer against it, and your pages get their types from it.

### Pick a builder

| Builder | Who may call | What you get |
|---|---|---|
| `user` | Anyone signed in and not banned. | `ctx.user` |
| `member` | A member of the active workspace. Membership is read again on every call, so someone removed is refused at once. | `ctx.user`, `ctx.workspace` |
| `admin` | An app administrator. The role is read again on every call. Writes also ask for a [recent sign-in](/docs/build/auth/access/step-up). | `ctx.user` |

`ctx.user` has `id`, `email`, `name`, `role` and `signInMethod`. `ctx.workspace` has `id`, `slug`, `name`, and the caller's `role` and `permissions` in it.

::warning
The builder checks who is calling, not which rows you return. Always filter by `ctx.user.id` or `ctx.workspace.id`, and check that a document passed in by id belongs to the caller ([Scope a table to a workspace](/docs/build/data/your-data#scope-a-table-to-a-workspace)).
::

A function that only your own backend calls should be an `internalQuery`, `internalMutation` or `internalAction` from Convex. Nobody outside the deployment can reach those.

### Ask more of one function

Add conditions beside `args`:

```ts [backend/strips.ts]
import { v } from 'convex/values'
import { backendError } from 'nuxt-backend/server'
import { member } from './backend'

export const remove = member.mutation({
  permission: 'strips:delete',
  recentSignIn: true,
  args: { id: v.id('strips') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const strip = await ctx.db.get('strips', id)
    if (strip?.workspaceId !== ctx.workspace.id) throw backendError('invalid_input', { field: 'id' })
    await ctx.db.delete('strips', id)
    return null
  },
})
```

| Option | On | What it asks |
|---|---|---|
| `permission` | `member` | A role in the workspace that has this [permission](/docs/build/auth/access/roles): one of your app's, or one of the package's, such as `billing:manage`. |
| `feature` | `user`, `member` | A [plan feature](/docs/build/billing/subscriptions/feature-gating#enforce-it-on-the-server). Needs the `billing` key of `defineBackend`. |
| `recentSignIn` | mutations, actions | `true`: a sign-in from the last ten minutes. A number: your own window in milliseconds. `false` turns it off on an `admin` write. |
| `sensitive` | queries, mutations, actions | `true`: an administrator [visiting the account](/docs/build/auth/admin#visit-an-account) can't run it. Use it where money or access is at stake. |
| `limit` | mutations, actions | The [rate limit](/docs/reference/backend/limits) each call counts against. `user` and `member` writes use `write` unless you name another. `false` turns it off. |

The checks run in this order: access and permission, plan feature, recent sign-in, rate limit. So someone who may not do a thing at all is refused, and isn't asked to sign in again first.

For a check the options don't cover, read `ctx` in the handler and throw a [`backendError`](/docs/build/data/read-write/errors). For example, `ctx.user.signInMethod` is `'passkey'` or `'email-otp'` for this session, and `null` during an administrator's visit.

To run your own triggers on every write, pass builders of your own as `builders` in `defineBackend` ([Aggregates](/docs/build/data/read-write/aggregates)).

### What a refused caller gets

Your page reads each refusal with `getBackendError` ([Handle errors](/docs/build/data/read-write/errors)):

| Code | When |
|---|---|
| [`unauthenticated`](/docs/reference/backend/errors#unauthenticated) | Nobody is signed in. |
| [`forbidden`](/docs/reference/backend/errors#forbidden) | Reason `banned`, `role` (not an administrator), `permission` (their role in the workspace doesn't have it), or `impersonating` (an administrator's visit). |
| `forbidden`, reason `passkey_only_admin` | An `admin` function [where administrators use a passkey](/docs/build/auth/admin#where-administrators-use-a-passkey): a public demo, or a preview with a public dev inbox. The administrator's account isn't passkey-only, or they didn't sign in with a passkey. |
| [`no_workspace`](/docs/reference/backend/errors#no_workspace) | A `member` function, and the caller has no active workspace. |
| `forbidden`, reason `not_member` | A `member` function, and the caller was removed from the active workspace. |
| [`feature_required`](/docs/reference/backend/errors#feature_required) | The plan lacks the feature. `data.plans` lists the plans that have it. |
| [`reauthentication_required`](/docs/reference/backend/errors#reauthentication_required) | The sign-in is too old for `recentSignIn`. |
| [`rate_limited`](/docs/reference/backend/errors#rate_limited) | Too many calls. |

### Test a function's rule

`asUser` signs a test in as a new account with its own workspace ([Test backend functions](/docs/test/functions)):

```ts [backend/studio.test.ts]
import { asUser, backendTest } from 'nuxt-backend/test'
import { expect, test } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'

const testApp = backendTest(schema, import.meta.glob('./**/*.ts'))

test('only a signed-in person gets a greeting', async () => {
  const t = testApp()
  const ada = await asUser(t, { email: 'ada@example.com' })
  expect(await ada.query(api.studio.greeting, {})).toBe('Signed in as ada@example.com')
  await expect(t.query(api.studio.greeting, {})).rejects.toThrow()
})
```

## Roles

A person has one role for the whole app, and one in each workspace they belong to.

### App-wide roles

Everyone starts as `user`. `admin` opens the [admin console](/docs/build/auth/admin) and the functions you build with `admin`. Any other name is a role of your own, such as `editor`. The package gives it no rights: your pages and functions decide what it allows.

To create your first administrator, see [Run the admin console](/docs/build/auth/admin#make-the-first-administrator). After that, administrators give roles from the Users tab. That tab offers `user` and `admin`. To give roles of your own, put `<AdminUsers>` on a page and list them:

```vue [app/pages/admin/people.vue]
<script setup lang="ts">
definePageMeta({ auth: { admin: true } })
</script>

<template>
  <AdminUsers :roles="['user', 'editor', 'admin']" />
</template>
```

Then check the role in the function that needs it. An account can hold several roles, separated by commas:

```ts [backend/editorial.ts]
import { v } from 'convex/values'
import { backendError } from 'nuxt-backend/server'
import { user } from './backend'

export const queue = user.query({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    if (!ctx.user.role?.split(',').includes('editor')) throw backendError('forbidden', { reason: 'role' })
    return 'Nothing to review yet.'
  },
})
```

### Workspace roles

Whoever creates a workspace is its `owner`. People they invite join as `member` or `admin`.

| Role | May |
|---|---|
| `owner` | Do everything an admin can, and [hand the workspace over](/docs/build/auth/workspaces#hand-a-workspace-to-another-owner) or delete it. A workspace always keeps at least one owner. |
| `admin` | Invite and remove people, make roles and give them, and manage the workspace's plan and credits. |
| `member` | Work in the workspace, and see its members and usage. |

A workspace can add roles of its own, and your app decides what each role may do in it: see [Roles and permissions](/docs/build/auth/access/roles). To change someone's role, see [Members](/docs/build/auth/workspaces#members).

### Check a role

For the whole app, ask for a role. In a workspace, ask for a permission:

| Where | App-wide role | In a workspace |
|---|---|---|
| A page | `auth: { role: 'editor' }` | `auth: { permission: 'strips:write' }` |
| Part of a page | `<Gate role="editor">` | `<Gate permission="strips:write">` |
| A function | `ctx.user.role` | `permission: 'strips:write'` on `member` |
| Your own script | `useAuth().hasRole('editor')` | `usePermissions().can('strips:write')` |

Administrators have checks of their own: `auth: { admin: true }` on a page, `useAuth().isAdmin` in a component, and the `admin` builder for a function. All three let in whoever can open `/admin`, even if you name [other roles or single accounts](/docs/build/auth/admin#choose-who-is-an-administrator).

The rule on a page and `isAdmin` only decide what is shown. The `admin` builder is what protects the data.

### When a change takes effect

A role change, a ban or signing a device out applies to the next write, and to the next call of any kind to a `member` or an `admin` function. A workspace role applies to the next call of any `member` function. The `admin` builder always reads the account again, so someone you demote is refused at once.

Only `user` queries can lag. They read the account from the session token, which is up to fifteen minutes old. For that long, they can still see the old app-wide role, or answer someone you banned or a device that was signed out. Where that matters, check in a mutation or use `admin` or `member`.

## Related

- [Protect pages and routes](/docs/build/auth/access/pages): rules, the 403 page and server routes.
- [Give roles permissions](/docs/build/auth/access/roles): what each person may do in a workspace.
- [Require a recent sign-in](/docs/build/auth/access/step-up): "Confirm it's you".
- [Gate features by plan](/docs/build/billing/subscriptions/feature-gating): what a plan unlocks.
- [Handle errors](/docs/build/data/read-write/errors): showing a refusal.
