---
title: Control access
description: "Who may open a page or call a backend function: how page rules and function builders work together, app-wide roles, workspace roles, how to make an administrator, and where to check each role."
kind: how-to
capability: auth
source: src/convex/core/authorization.ts
navigation:
  title: Access and roles
  icon: i-lucide-key-round
---

You control access in two places. A page says who may open it, and a backend function says who may call it:

```vue [app/pages/studio.vue]
<script setup lang="ts">
definePageMeta({ auth: { workspace: ['owner', 'admin'] } })
</script>
```

```ts [backend/studio.ts]
import { v } from 'convex/values'
import { member } from './backend'

export const overview = member.query({
  roles: ['owner', 'admin'],
  args: {},
  returns: v.object({ workspace: v.string() }),
  handler: async ctx => ({ workspace: ctx.workspace.name }),
})
```

**The function is the one that protects your data.** Anyone can call a public function without opening your page, so the page rule only saves people from a screen they can't use. Write both.

Four things can decide what a person may do:

- **Who they are:** signed in, and not banned.
- **Their app-wide role:** `user`, `admin`, or one of yours.
- **Their workspace:** whether they belong to it, their role in it, and what its plan includes.
- **How recently they signed in:** a few sensitive actions ask people to [confirm it's them](/docs/build/auth/access/step-up).

[Protect pages and routes](/docs/build/auth/access/pages) has every page rule, and [Protect backend functions](/docs/build/auth/access/functions) has every function option. To show or hide part of a page, use [`<Gate>`](/docs/build/ui/gate).

## Roles

A person has one role for the whole app, and one in each workspace they belong to.

### App-wide roles

Everyone starts as `user`. `admin` opens the [admin console](/docs/build/auth/admin) and the functions you build with `admin`. Any other name is a role of your own, such as `editor`. It means only what your pages and functions make of it.

To create your first administrator, see [Run the admin console](/docs/build/auth/admin#make-the-first-administrator). After that, administrators give roles from the Users tab. To offer your own roles there, list them on a page of yours:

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
| `owner` | Do everything an admin can. A workspace always keeps at least one owner. |
| `admin` | Invite and remove people, change their roles, and manage the workspace's plan and credits. |
| `member` | Work in the workspace, and see its members and usage. |

These three are fixed: workspace owners can't define roles of their own yet ([Roadmap](/docs/start/roadmap#service-app-features)). To change someone's role, see [Members](/docs/build/auth/workspaces#members).

### Check a role

| Where | App-wide role | Workspace role |
|---|---|---|
| A page | `auth: { role: 'editor' }` | `auth: { workspace: 'owner' }` |
| Part of a page | `<Gate role="editor">` | `<Gate workspace="owner">` |
| A function | `ctx.user.role` | `roles: ['owner']` on `member` |
| Your own script | `useAuth().hasRole('editor')` | `useWorkspace().role` |

Administrators have checks of their own: `auth: { admin: true }` on a page, `useAuth().isAdmin` in a component, and the `admin` builder for a function. All three let in whoever can open `/admin`, even if you name [other roles or single accounts](/docs/build/auth/admin#choose-who-is-an-administrator). The first two only decide what is shown. The `admin` builder is what protects the data.

### When a change takes effect

A role change or a ban applies to the person's next write, and a workspace role to their next call of any kind. The `admin` builder always reads the account again, so someone you demote is refused at once.

Only `user` queries can lag. They read the session token, which is up to fifteen minutes old, so for that long they can still see the old role or answer someone you just banned. Where that matters, check in a mutation or use `admin` or `member`.

## Related

- [Protect pages and routes](/docs/build/auth/access/pages): rules, the 403 page and server routes.
- [Protect backend functions](/docs/build/auth/access/functions): the `user`, `member` and `admin` builders.
- [Require a recent sign-in](/docs/build/auth/access/step-up): "Confirm it's you".
- [Gate features by plan](/docs/build/billing/subscriptions/feature-gating): what a plan unlocks.
