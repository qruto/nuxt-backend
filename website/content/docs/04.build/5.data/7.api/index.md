---
title: Let other programs in
description: "Give a workspace API keys, so its own scripts and tools can read and change its data. You list what a key may call, and the workspace's admins make the keys on the settings page."
kind: how-to
capability: data
source: src/convex/keys/index.ts
related:
  - /docs/build/auth/workspaces
  - /docs/build/billing/credits
  - /docs/reference/backend/limits
navigation:
  title: API keys
  icon: i-pixelarticons-lock
---

A customer may want to use your app from a program of their own. A shop's website could ask your app for its newest comic strips, for example. For that, the program needs an address to call and a key that says whose data it may see.

You write what can be called. The package makes the keys, checks every call, holds each key to its limits, and shows the people who run the workspace a page where they manage them.

## Turn on API keys

Add two keys to `defineBackend`. `permissions` names what a program may be allowed to do, with the words a person chooses it by. `apiKeys: {}` turns the keys on:

```ts [backend/backend.ts]
import { defineBackend } from 'nuxt-backend/server'
import { config } from './config.generated'

export * from 'nuxt-backend/api'

export const backend = defineBackend({
  ...config,
  permissions: {
    'strips:read': 'Read comic strips',
    'strips:write': 'Create and change comic strips',
  },
  apiKeys: {},
})

export const { user, member, admin, key } = backend.functions
```

A permission is a thing and what is done to it, in lower case, joined by a colon. Names that start with `billing`, `members`, `workspace` and a few more are the package's own, so no key can ever get them.

[Roles](/docs/build/auth/access/roles) use the same list. Owners and admins have each permission, and `'strips:read': { label: 'Read comic strips', role: 'member' }` gives it to everyone in the workspace.

To show the words in each person's language, write a [label key](/docs/reference/configuration/labels) in their place: `'strips:read': 'app.canReadStrips'`.

## Say what a key may call

`key` is a builder like `member`, for calls that a program makes. Declare the endpoints in `backend/v1.ts`, and pass them to `defineApi`:

```ts [backend/v1.ts]
import { v } from 'convex/values'
import { backend, key } from './backend'

const strip = v.object({ id: v.id('strips'), title: v.string() })

export const { read, write, describe } = backend.defineApi({
  'GET /strips': key.query({
    permission: 'strips:read',
    summary: 'The newest comic strips',
    args: { limit: v.optional(v.number()) },
    returns: v.array(strip),
    handler: async (ctx, { limit = 20 }) => {
      const strips = await ctx.db.query('strips')
        .withIndex('by_workspace', q => q.eq('workspaceId', ctx.workspace.id))
        .order('desc')
        .take(Math.min(limit, 100))
      return strips.map(({ _id, title }) => ({ id: _id, title }))
    },
  }),
})
```

Export all three names. The file's name is the version, so these endpoints are at `/api/v1`.

::warning
Read and write only rows of `ctx.workspace.id`. A key belongs to one workspace, and nothing but your handler keeps it away from the rows of another.
::

[Write an endpoint](/docs/build/data/api/endpoints) shows how to take input, change data, charge credits and refuse a call.

## Make a key

Open `/settings` as an owner or an admin of a workspace, or with a [role](/docs/build/auth/access/roles) that has `api-keys:manage`. The section **API keys** is there once `apiKeys` is on. Press **New key**, name the program, choose what it may do and how long the key works.

Nobody gives a key more than they may do themselves. Someone whose role can't publish strips can't make a key that does, or read the new secret of one. They can still turn it off.

The secret is shown once, so copy it then. The package keeps only its hash, and nobody can read it again. It looks like `panels_live_9fK2…`, and starts with the name of your app, so whoever finds one in a log knows what it opens. On a dev deployment, it says `test` instead of `live`.

## Call your API

Send the key in the `Authorization` header, to your app's own address:

```bash [Terminal]
curl https://your-app.com/api/v1/strips?limit=5 \
  -H "Authorization: Bearer panels_live_9fK2…"
```

```json
[{ "id": "k57d8…", "title": "Moon Cats" }]
```

A key is for programs on a server. In a web page or a mobile app, anyone could take it out and use it.

## What happens to a key

- **It belongs to the workspace.** It keeps working when the person who made it leaves. Whoever manages the keys then gets a notice which keys that person has seen the secret of.
- **It ends.** Whoever makes a key picks a day, a year away at most. The workspace gets a notice two weeks before, and again three days before.
- **It can get a new secret.** **New secret** keeps the name and the permissions. The old secret can work for one more day or week, so that there is time to change it everywhere.
- **It can be turned off,** at once and for good.
- **It stops when its maker's account is banned.** Someone else who manages the keys starts it again with a new secret. The old secret never works again.

Making a key, changing it or giving it a new secret asks for a [recent sign-in](/docs/build/auth/access/step-up). Turning one off doesn't, because that is how you stop a leak.

Every change is on the workspace's [activity trail](/docs/build/auth/admin/audit-log). Calls aren't: each key shows when it was last used.

## Limit what a key can use

Each key can make 120 calls a minute, and all keys of a workspace together 600. Whoever goes over gets the status 429 and the header `Retry-After`. Change them under [`limits`](/docs/reference/backend/limits), as `apiKey` and `apiWorkspace`.

A call that costs [credits](/docs/build/billing/credits) takes them from the workspace. So that one program can't use them all, a key can have a monthly cap. Once it has spent that much, its next call that costs credits is refused until the month is over (UTC).

If calls are what you sell, start billing from a catalog made for it: `npx nuxt-backend add billing --catalog api` ([Pick a first catalog](/docs/build/billing/setup#pick-a-first-catalog)).

## The options

| Option | Default | What it does |
|---|---|---|
| `prefix` | your app's name | What every secret starts with: up to 16 lower-case letters and digits. |
| `maxPerWorkspace` | `50` | How many working keys a workspace can have, 200 at most. |
| `maxDays` | `365` | The longest a key can work, in days. With `false`, a key can also have no end. |
| `openapi` | `'public'` | Who can read [the description of your API](/docs/build/data/api/description). |

## Build your own page

`<ApiKeySettings>` is the section on `/settings`, and works on any page. It shows nothing to members who may not manage keys. For your own markup, use `useApiKeys`:

```vue [app/components/KeyList.vue]
<script setup lang="ts">
const { keys, canManage, revoke, isPending, error } = useApiKeys()
</script>

<template>
  <ul v-if="canManage">
    <li v-for="entry in keys" :key="entry.id">
      {{ entry.name }}, {{ entry.start }}…{{ entry.end }}
      <button v-if="entry.status === 'active'" type="button" :disabled="isPending" @click="revoke(entry.id)">Turn off</button>
    </li>
  </ul>
  <p v-if="error" role="alert">{{ error.message }}</p>
</template>
```

It also has `create`, `replace` and `update`. Run those through [`withReauthentication`](/docs/build/auth/access/step-up), as they need a recent sign-in. To keep the form's logic and write only the markup, take `useApiKeySettings` from `#backend/headless`.

## Related

- [Write an endpoint](/docs/build/data/api/endpoints): input, writes, credits, errors and versions.
- [Describe your API](/docs/build/data/api/description): the file that documentation and client libraries are made from.
- [Send webhooks](/docs/build/data/api/webhooks): the other way, your app tells a customer's system what happened.
- [Roles and permissions](/docs/build/auth/access/roles): who may manage the keys.
- [`<ApiKeySettings>`](/docs/reference/components/workspaces#apikeysettings): its props, slots and events.
