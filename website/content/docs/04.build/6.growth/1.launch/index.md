---
title: Launch in phases
description: "Open your app step by step: a waitlist while you build, invitations while you test with real people, then sign-up for everyone. You move between them in the admin console, without a deploy."
kind: how-to
capability: auth
source: src/convex/access/index.ts
navigation:
  title: Launch phases
  icon: i-pixelarticons-party-popper
---

By default anyone can sign up. Add the `access` key, and your app opens in three phases instead:

```ts [backend/backend.ts]
export const backend = defineBackend({
  ...config,
  access: {
    phases: ['early-access', 'invite-only', 'public'],
    domains: ['panels.example'],
  },
})
```

A new deployment starts in the first phase you list. To skip one, leave it out: `['invite-only', 'public']` has no waitlist. Everyone whose address ends in one of your `domains` can always sign up, so put your team's domain there.

| Phase | A new person |
|---|---|
| `early-access` | Joins the [waitlist](/docs/build/growth/launch/waitlist) and sees their place. |
| `invite-only` | Is asked for an [invite code](/docs/build/growth/launch/invites). |
| `public` | Signs up. |

People who already have an account can always sign in. You build no screens for this: `<AuthForm>` has the steps `waitlisted` and `invite-code`.

## Let yourself in first

On a new deployment nobody has an account, and a closed phase lets nobody in. So admit yourself before you sign in:

```bash
npx nuxt-backend doctor --fix
```

It asks for your address and admits it. Sign in with that address, then run the command again to become an [administrator](/docs/build/auth/admin#make-the-first-administrator).

## Show the phase on your pages

`useAccessPhase()` gives you the current phase, so your landing page can show the waitlist form, the way in for invited people, or the sign-up:

```vue [app/pages/index.vue]
<script setup lang="ts">
const { phase } = useAccessPhase()
</script>

<template>
  <WaitlistForm v-if="phase === 'early-access'" />
  <NuxtLink v-else-if="phase === 'invite-only'" to="/login">I have an invite</NuxtLink>
  <NuxtLink v-else to="/login">Start making strips</NuxtLink>
</template>
```

The server renders the phase, so the page never shows the wrong version first. You also get `isPublic`, `isLoading` and `error`.

## Change the phase

An administrator changes it in the **Access** tab of the admin console, after a [recent sign-in](/docs/build/auth/access/step-up). It works from the next request, and a deploy never resets it.

- **From early access to invite only:** nobody new can join the waitlist. Everyone on it keeps their place, and you can still admit them.
- **To public:** nobody is signed up automatically. People who were waiting sign up when they next come by, and you can [tell them](/docs/build/growth/launch/waitlist#launch).
- **In an emergency:** the [sign-up switch](/docs/operate/flags#kill-switches) closes sign-up in every phase.

## What admits a new address

In a closed phase, a new person needs a ticket. Each of these is one:

| Ticket | Where it comes from |
|---|---|
| An invite code or an access link | [An administrator](/docs/build/growth/launch/invites), or [a member who brings friends](/docs/build/growth/launch/invites#let-members-bring-friends) |
| An invitation by address | [An administrator](/docs/build/growth/launch/invites#invite-people-by-address) |
| An admitted place on the waitlist | [A wave](/docs/build/growth/launch/waitlist#admit-in-waves) |
| An invitation to a workspace, by email or [with a link](/docs/build/auth/workspaces#invite-with-a-link) | [An owner or an admin of it](/docs/build/auth/workspaces#invite-people) |
| A gift | [Someone who paid for it](/docs/build/growth/offers/gifts), for one new person |
| An address on one of your domains | `domains` |

The tickets that belong to an address count once a sign-in code proves the person has it. If you turn passwords on, someone who signs up with one needs an invite code or an access link.

Each account can bring up to ten new people through workspace invitations. Someone a member brought in, through one or through [a member's link](/docs/build/growth/launch/invites#let-members-bring-friends), can bring nobody. To change the number, set `workspaceInvitations` under `access`. With `false`, these invitations let no new person in.

If a `canSignIn` function of your own kept your app closed until now, delete that check. It would refuse invited people and gift recipients too, and the phases let them in. Keep [`canSignIn`](/docs/build/auth/setup#gate-who-signs-in) for rules the phases don't know. It still runs after them, and receives the kind of ticket as `ticket`.

## An example launch

1. **Early access.** Your landing page collects the waitlist while you build.
2. **Waves.** Each week you admit the next 50 people. Each gets one "You're in" email.
3. **Invite only.** The waves go well, so you move on. Your first users share invite codes with friends.
4. **Public.** You open sign-up to everyone, and send one email to the people who asked for launch news.

Make a wave only as big as your email plan and your support can handle. The Waitlist tab shows how much email you have left.

## Good to know

- **Everyone gets a sign-in code,** even in a closed phase. Only after the code does a new person learn that they need a ticket. So nobody can find out who has an account.
- **A rush of new people doesn't slow down the others.** Codes to new addresses have [a limit of their own](/docs/reference/backend/limits).
- **There is one phase for the whole app,** not one per workspace or country.
- The [activity trail](/docs/build/auth/admin/audit-log) records each change of phase, and which ticket let each person in.

## Test it

```ts [backend/access.test.ts]
import { asUser, backendTest } from 'nuxt-backend/test'
import { expect, test } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'

const testApp = backendTest(schema, import.meta.glob('./**/*.ts'))

test('a new deployment opens in early access', async () => {
  const ada = await asUser(testApp(), { email: 'ada@panels.example' })
  expect(await ada.query(api.backend.getAccessPhase, {})).toMatchObject({ phase: 'early-access' })
})
```

By hand: sign in with an address outside your domains. After the code, you see the waitlist step.

## Related

- [Run a waitlist](/docs/build/growth/launch/waitlist): early access, from the first join to the launch.
- [Hand out invites](/docs/build/growth/launch/invites): codes, links and invitations by address.
- [Measure growth](/docs/build/growth/measure): how many people each ticket brought.
- [Guardrails on growth features](/docs/start/concepts/principles#guardrails-on-growth-features): the rules behind these defaults.
