---
title: "Pages and components"
description: "See every page your app has from the first day, from sign-in to the admin console, with its address and who can open it. You can move a page, turn it off or change how it looks."
kind: landing
capability: ui
navigation:
  title: Overview
  icon: i-pixelarticons-compass
---

Install the module, and your app already has pages to sign in, buy a plan, manage a workspace and edit a profile. There is nothing to write. [Move one, or turn it off](#the-pages-you-have), with a line of config.

To see them all in a finished app first, [run the playground](/docs/start/playground).

Each page is built from components that you can also place in pages of your own. Each component runs on a composable, so you can write all the markup yourself when you need to.

## In this section

::card-group
  :::card{icon="i-pixelarticons-window-frame" title="App shell and gate" to="/docs/build/ui/app-shell"}
  A header with your brand, the workspace, notifications and the account, notices below it, and [parts only some people see](/docs/build/ui/app-shell#show-parts-of-a-page-to-the-right-people).
  :::

  :::card{icon="i-pixelarticons-human-arms-up" title="Accessibility" to="/docs/build/ui/accessibility"}
  What the components promise people with a keyboard or a screen reader.
  :::

  :::card{icon="i-pixelarticons-colors-swatch" title="Customize" to="/docs/build/ui/customize"}
  Seven ways to change the look, the words and the markup, from the lightest.
  :::
::

## The pages you have

Each page has a key, which you use to move it or turn it off. `pricing`, `gifts` and `referral` wait for [billing](/docs/build/billing): an app that sells nothing has no such pages. `connect` and `connectedApps` wait for the `agents` key.

| Key | Address | What people do there | Who can open it |
|---|---|---|---|
| `login` | `/login` | [Sign in](/docs/build/auth/sign-in) with a passkey or an emailed code. | everyone |
| `welcome` | `/welcome` | Go through the [first steps](/docs/build/growth/engage#guide-people-to-their-first-result) after signing up. | signed in |
| `profile` | `/profile` | Change their name, picture, email address and language, and choose their emails. | signed in |
| `security` | `/security` | Manage passkeys and sessions, and [export or delete the account](/docs/build/auth/accounts/data). | signed in |
| `keepAccount` | `/account/keep` | Keep an account that is about to be deleted, from the link in the email. | everyone with the link |
| `connectedApps` | `/connected-apps` | See the [AI assistants](/docs/build/auth/accounts/assistants) they connected, and disconnect one. | signed in |
| `connect` | `/connect` | Allow or refuse an assistant that asks to be connected. | signed in |
| `settings` | `/settings` | Manage the [workspace](/docs/build/auth/workspaces), its members, plan, credits, invoices and usage. | signed in |
| `acceptInvitation` | `/accept-invitation` | Accept or decline an invitation to a workspace. | signed in |
| `join` | `/join` | Join a workspace with its [invite link](/docs/build/auth/workspaces#invite-with-a-link). | everyone with the link |
| `pricing` | `/pricing` | Compare [plans and credit packs](/docs/build/billing/pricing-page), and buy. | everyone |
| `gifts` | `/gifts` | See the [gifts](/docs/build/growth/offers/gifts#manage-gifts) they sent and received. | signed in |
| `unsubscribe` | `/unsubscribe` | [Leave a newsletter](/docs/build/email/preferences), or confirm that they want it. | everyone with the link |
| `invite` | `/invite` | Use an [invite link or code](/docs/build/growth/launch/invites). | everyone |
| `waitlist` | `/waitlist` | Join the [waitlist](/docs/build/growth/launch/waitlist), and see their place. | everyone |
| `referral` | `/r/:code` | See who [referred them](/docs/build/growth/offers/referrals#claim-a-referral), sign up and claim the reward. | everyone |
| `admin` | `/admin` | Run the app from the [admin console](/docs/build/auth/admin). | administrators; a 404 for everyone else |
| `report` | `/report` | [Report illegal content](/docs/ship/compliance/moderation), or ask for an intimate image to be removed. | everyone |
| `privacy` | `/legal/privacy` | Read your [privacy policy](/docs/ship/compliance/privacy#legal-pages). | everyone |
| `terms` | `/legal/terms` | Read your terms of service. | everyone |
| `subprocessors` | `/legal/subprocessors` | See which services process personal data. | everyone |
| `accessibility` | `/legal/accessibility` | Read your [accessibility statement](/docs/ship/compliance/accessibility). | everyone |

A signed-out visitor to a private page goes to sign in, and comes back to that page afterwards.

::warning
The legal pages are drafts, not legal advice. Have a lawyer review them before you launch, or turn them off and publish your own.
::

### Move a page

Give its key another address:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['nuxt-backend'],
  backend: {
    pages: {
      pricing: '/plans',
      settings: '/account',
    },
  },
})
```

This is the only place to change. Redirects and the links between pages follow. Emails follow once you deploy your backend, which writes their links.

In your own links, read the address with `usePagePath`. It also follows the visitor's language with `@nuxtjs/i18n`, and is `null` for a page that is off:

```vue [app/components/PlansLink.vue]
<script setup lang="ts">
const pricing = usePagePath('pricing')
</script>

<template>
  <NuxtLink v-if="pricing" :to="pricing">See the plans</NuxtLink>
</template>
```

### Turn a page off

Set its key to `false`:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['nuxt-backend'],
  backend: {
    pages: { pricing: false },
  },
})
```

The packaged components hide their links to it. `login` is different: with `login: false`, signed-out visitors are still sent to `/login`, so put your own sign-in page there.

To change a page instead, [customize it](/docs/build/ui/customize), or [replace it](/docs/build/ui/customize/parts#replace-a-page) with a page of your own at the same address.

### The frame

Every packaged page has the same frame:

- The page's heading, which is also the title of the browser tab. Both come from the page's [labels](/docs/build/ui/customize/labels#the-groups).
- [Notices](/docs/build/ui/app-shell#notices) above the content. They come and go without touching the page, so a half-filled form stays as it is.
- A `<main>` landmark with `data-backend-page`, so that your CSS can find the page.
- [`<ConnectionStatus>`](/docs/build/data/read-write#when-the-connection-drops) at the end, for when the connection drops.

The page's outermost element is a plain `<div>` around the notices and the `<main>`, so a page transition always has one element to move.

Inside a layout with [`<AppShell>`](/docs/build/ui/app-shell), the shell already has the notices, the landmark and the connection status, so the page leaves them out.

### Search engines

The package tells search engines which pages to leave out:

| Pages | Search engines |
|---|---|
| Pages that ask for a sign-in, yours included | Kept out |
| `/login`, `/invite`, `/waitlist`, `/unsubscribe`, `/account/keep`, `/r/:code` | Kept out, because their links can contain a code or a token |
| `/pricing`, `/report` and the legal pages | Can list them |

The pages that are kept out have a `noindex` meta tag. `@nuxtjs/robots` and `@nuxtjs/sitemap` follow the same rules if you use them.

When a page of yours [replaces a private one](/docs/build/ui/customize/parts#replace-a-page):

- **With `definePageMeta({ auth: true })`** it stays private, out of search engines and out of caches.
- **Without it** anyone can open the page and search engines may list it. `nuxt dev` prints a warning, in case you forgot. It still stays out of caches.

### Caches

A page rendered for a signed-in person contains their session. So the package turns every cache off for private pages, packaged and yours, and sends `cache-control: private, no-store`. Translated copies such as `/fr/settings` are covered too, and every `alias` of your page.

The server renders a cached page signed out, for everyone, and the browser loads the session afterwards. A page that needs sign-in would send everyone to the sign-in page. So give cache rules only to the public pages they are for, and never to the whole app:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  routeRules: {
    '/': { swr: 3600 },
    '/blog/**': { swr: 3600 },
  },
})
```

If a rule with a wildcard covers a private page, the module warns you when the app starts. It also warns about a private page of yours that it can't cover, such as `[...slug].vue`: turn the caches off for that one with a rule of your own.

Name `auth` in the page's own `definePageMeta`. The build then sees that the page is private, also when the value is imported. It can't see `auth` inside a spread, such as `definePageMeta({ ...shared })`.

::warning
Never cache a page that reads [signed-in data](/docs/build/data/read-write#signed-in-reads), even if anyone can open it. The stored copy would be wrong for everyone.
::

## Good to know

- **The pages never offer what your backend would refuse.** A member who can't manage billing sees no checkout button, and a signed-out visitor sees a sign-in link. Your functions still check every call.
- **Prices come from your billing catalog.** The pricing page shows what checkout charges.
- **No UI library is needed,** and any of them works beside these components.
- **Only what you use is loaded.** Each component brings its own CSS, and `css: false` removes it.

## The inventory

Everything the package has for this part of your app, with a link to the reference of each:

::what-you-get{area="ui"}
::
