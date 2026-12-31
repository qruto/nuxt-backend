---
title: "Auth, accounts and workspaces"
description: "Sign people in with email codes and passkeys, and protect your pages and backend functions. Accounts, shared workspaces and an admin console come with it."
kind: landing
api: /docs/reference/api/auth
source: src/convex/auth/index.ts
navigation:
  title: Overview
  icon: i-pixelarticons-compass
---

Auth answers two questions for every request: who is this, and what may they do. People sign in with a code sent to their email, or with a passkey: a key their device keeps, unlocked with a fingerprint, a face or a PIN. There are no passwords, social sign-in or magic links ([why](/docs/start/concepts/principles#email-codes-and-passkeys-only)). Your pages and backend functions each say in one line who may use them.

Auth is always on, and a new app already has the pages: `/login`, `/profile`, `/security`, `/settings` for workspaces, and `/admin` for you.

## Your first protected page

Add one line to a page. Signed-out visitors go to `/login` and come back when they have signed in:

```vue [app/pages/studio.vue]
<script setup lang="ts">
definePageMeta({ auth: true })

const { user } = useAuth()
</script>

<template>
  <p>Welcome back, {{ user?.name || user?.email }}.</p>
</template>
```

A page rule decides what people see. The data behind the page needs its own check, so build your backend functions with `user`, `member` or `admin` from `backend/backend.ts`:

```ts [backend/studio.ts]
import { v } from 'convex/values'
import { user } from './backend'

export const greeting = user.query({
  args: {},
  returns: v.string(),
  handler: async ctx => `Signed in as ${ctx.user.email}`,
})
```

A signed-out caller is refused before the handler runs.

To try it, open `/studio` and sign in. While you develop, the code prints in the terminal that runs `nuxt-backend dev`.

## How it fits together

Auth runs inside your own Convex deployment, on the open-source library [Better Auth](https://www.better-auth.com). It stores accounts, sessions and workspaces in the package's own tables next to your data, and no other auth service is involved. These are its parts, in the order a person meets them:

1. **Sign in.** `/login` asks for an address, emails a code, then offers to save a passkey. The first sign-in creates the account and its personal workspace.
2. **Work in a workspace.** Every account has at least one. The one a person is working in now is the **active workspace**, and their session records which one that is.
3. **Protect.** `definePageMeta({ auth })` guards a page, and the three builders guard a function.
4. **Let people manage themselves.** They edit their profile, remove devices, export their data and delete their account without asking you.
5. **Run it.** Administrators find accounts, review activity and open the app to new people at `/admin`.

## Before you go live

Production needs three things from you:

- Set `AUTH_SECRET` and `SITE_URL` on the production deployment, and the `EMAIL_*` variables that deliver the codes ([Resend](/docs/build/email/resend)).
- Turn on a [bot check](/docs/build/auth/sign-in/bots#create-the-account), so nobody can make your app email strangers.
- [Make yourself an administrator](/docs/build/auth/admin#make-the-first-administrator).

`npx nuxt-backend doctor --prod --only auth,email,protection` names whatever is missing.

## Where to go next

::card-group
  :::card{icon="i-pixelarticons-login" title="Sign users in" to="/docs/build/auth/sign-in"}
  Codes, passkeys and the session in your pages. Then [your own sign-in page](/docs/build/auth/sign-in/custom-page) and [bot checks](/docs/build/auth/sign-in/bots).
  :::

  :::card{icon="i-pixelarticons-lock" title="Control access" to="/docs/build/auth/access"}
  Roles, [page rules](/docs/build/auth/access/pages), [function builders](/docs/build/auth/access#protect-backend-functions) and [a recent sign-in](/docs/build/auth/access/step-up) for sensitive actions.
  :::

  :::card{icon="i-pixelarticons-avatar-circle" title="Accounts" to="/docs/build/auth/accounts"}
  Profiles, [passkeys and devices](/docs/build/auth/accounts#manage-passkeys-and-sessions), [export and deletion](/docs/build/auth/accounts/data), [consents](/docs/build/auth/accounts/consents), and [AI assistants](/docs/build/auth/accounts/assistants) people connect.
  :::

  :::card{icon="i-pixelarticons-users" title="Workspaces" to="/docs/build/auth/workspaces"}
  Shared spaces with invitations, members and built-in roles.
  :::

  :::card{icon="i-pixelarticons-crown" title="Admin console" to="/docs/build/auth/admin"}
  Every account and workspace at `/admin`, the [activity trail](/docs/build/auth/admin/audit-log), and [tabs of your own](/docs/build/auth/admin#add-your-own-admin-tabs).
  :::

  :::card{icon="i-pixelarticons-key" title="Set up and hooks" to="/docs/build/auth/setup"}
  The `auth` key of `defineBackend`: who may sign in, and your code when an account is created or deleted.
  :::
::

To open your app in stages, with a waitlist or invite codes, see [Launch in phases](/docs/build/growth/launch).

## What you get

Everything the package ships for this part of the app, generated from the code. Each name links to its reference entry.

::what-you-get{area="auth"}
::

Programs sign in with [API keys](/docs/build/data/api). Roles that a workspace owner defines are not built yet ([Roadmap](/docs/start/roadmap#service-app-features)).
