---
title: Customize
description: "Pick the lightest of seven ways to change the packaged UI, from three lines of CSS to owning the source. When you need the source, copy a file into your app with eject."
kind: concept
capability: ui
source: src/cli/eject.ts
navigation:
  title: Overview
  icon: i-pixelarticons-colors-swatch
---

You can change everything the package shows. Start with the lightest way that does the job, because whatever you don't take over keeps improving when you upgrade.

## Pick a way

Each row gives you more to change, and more to maintain, than the one above it:

| You want to change | Use | What becomes yours |
|---|---|---|
| Nothing | The [packaged pages](/docs/build/ui#the-pages-you-have) | Nothing. |
| Colors, corners, fonts | [Tokens](/docs/build/ui/customize/tokens) | A few CSS variables. |
| Words, or the language | [Labels](/docs/build/ui/customize/labels) and [translation](/docs/build/ui/customize/labels#translate-the-ui) | The text. |
| One region, in one place | [A slot](/docs/build/ui/customize/parts#one-place-only) | That region. |
| One region, everywhere | [A part](/docs/build/ui/customize/parts) | A component with the part's name. |
| All the markup | [The composables](/docs/build/ui/customize/parts#build-on-the-composables) | The whole page. State, actions and accessibility attributes still come from the package. |
| The source itself | [Eject](#eject) | A copy of the file. |

To style everything with your own CSS, load none of the package's:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['nuxt-backend'],
  backend: { css: false },
})
```

The components keep their markup, their `data-*` attributes and their behavior.

## Eject

`eject` copies a packaged file into your app, for you to edit:

```bash
npx nuxt-backend eject PricingPlanCard
```

| You want | Command | Where it goes |
|---|---|---|
| A part or a component | `npx nuxt-backend eject AuthForm` | `app/components/AuthForm.vue`, with its CSS |
| A page | `npx nuxt-backend eject page:pricing` | `app/pages/pricing.vue`, with its sign-in rule if it has one. A page that you [moved](/docs/build/ui#move-a-page) goes to its own address |
| An email | `npx nuxt-backend eject email:invite` | `backend/emails/invite.ts` |

`npx nuxt-backend eject --list` prints every name, and marks the ones you already have.

Your copy is used right away in place of the packaged one. An email is also listed under `email: { templates }` in `backend.ts`. The command does that for you. If it can't read your `defineBackend` call, it prints the line to add ([Change one email](/docs/build/email/templates#change-one-email)).

A parameter in an address is written the way Nuxt names files: `page:referral`, at `/r/:code`, becomes `app/pages/r/[code].vue`. If no file name can give the address, such as `/r/:code(\d+)`, the command says so and writes nothing.

Some pages are only a frame around a component that you can't eject: `admin`, `accessibility`, `invite`, `keepAccount`, `privacy`, `referral`, `report`, `subprocessors`, `terms`, `unsubscribe` and `waitlist`. Their copy lets you change what is around it. To change what is inside, use labels, or build the page with [the composables](/docs/build/ui/customize/parts#build-on-the-composables).

For the admin console, `AdminUsers` and `AdminWorkspaces` are [components of their own](/docs/build/auth/admin#build-your-own-admin-page).

An existing file is never overwritten, unless you add `--force`. To go back, delete your copy.

### Keep it up to date

The first line of the copy says which version it came from. `npx nuxt-backend eject --diff` compares every copy, and tells you when the original has changed:

```text
Ejected files
  PricingPlanCard      0.7.0 → 0.8.0      2 upstream changes
                       npx nuxt-backend eject --diff PricingPlanCard
```

With a name, it shows the changes. It downloads the old version from jsDelivr, so it needs the network. Copy over the changes you want, then write the new version in the first line of your file.

Nothing edits your copy for you, so fixes reach it only this way, including those for security and accessibility. Your copy imports what it needs from `#backend/runtime`, which [may change in any release](/docs/reference/nuxt#files-of-the-package).

## Why it works this way

A component decides who may press a button, says what went wrong, and tells a screen reader what changed. Each step down the table makes one more of these jobs yours, so take the first one that is enough.

There is no separate set of unstyled components. They would still fix the markup for you, so they rarely fit a design system better than `css: false` or the composables.

The package doesn't depend on a UI library. Use the one you like in slots, parts and pages of your own.

## What this means for you

- Use the packaged pages first, and change them later.
- Before you fill a slot, check whether a token or a label is enough.
- From slots on, [accessibility](/docs/build/ui/accessibility#what-a-replacement-must-keep) is yours for the region you replace.
- A page of your own needs its own [sign-in rule](/docs/build/auth/access/pages).
- `npx nuxt-backend doctor` lists every component of yours that replaces a packaged one.
