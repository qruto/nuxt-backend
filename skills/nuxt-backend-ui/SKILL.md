---
name: nuxt-backend-ui
description: The packaged UI of a Nuxt app on nuxt-backend, and how to change it. The app shell, notices and <Gate>, the --bk-* tokens, every word as a label in appConfig.backend, translation with @nuxtjs/i18n, slots, replacing a part or a page, headless composables with bind and #backend/a11y, npx nuxt-backend eject, css false and moving or turning off a page. Use when restyling, rewording, translating or rearranging the packaged pages and components (sign-in, pricing, settings, profile, security, admin), or replacing one with your own. Read the nuxt-backend core skill first.
---

# nuxt-backend: pages and components

The module mounts its pages and auto-imports its components. The `nuxt-backend` core skill
holds the rules every change follows. The package depends on no UI library: put any kit's components
in slots, parts or markup of your own.

## Rules

- **Take the lightest way that does the job**, in the order below. What you don't take over keeps
  improving with upgrades.
- **The screen protects nothing.** `<Gate>` and page rules decide what people see. Check the same rule in
  the function, with `user`, `member` or `admin`.
- **The sign-in rule doesn't come with an address.** A page in place of a private one needs
  `definePageMeta({ auth: true })`, and one in place of `/admin`
  `definePageMeta({ auth: { admin: true, hidden: true } })`. Without it, anyone can open the page.
- **Never cache a page that reads signed-in data**, and never put `swr`, `isr` or `cache` on `/**`.
- **Never hard-code text around a packaged component.** Change its label.

## Frame the app

- `<AppShell>` in `app/layouts/default.vue`, with the `brand`, `nav` and `actions` slots. It has the `<main>`
  element, the workspace switcher (`:switcher="false"` hides it), the bell, the account menu, the notices, the
  consent dialog and the connection message. `useAppShell()` gives the same to a header of your own.
- Without the shell, put `<BackendNotices />` in the layout once. A slot named after a notice replaces it
  (`low-credits`, `past-due`, `gift`, …), and an empty slot turns it off. Never turn `impersonation` off.
- `<Gate signed-in | workspace | feature | quota | role>` with a `#fallback` slot. Every prop set must pass.
  The server renders `#loading`, never the content.

## Change the UI, lightest first

1. **Tokens.** Set `--bk-*` on `:root` in any stylesheet; yours always win. Limit one to a component with
   its attribute (`[data-pricing='table']`). State is in `data-state`, `data-disabled`, `data-invalid`,
   `data-loading` and `data-current`; `[data-backend]` is on the outermost element of each component. Set
   `color-scheme` in CSS, or only the light colors show. Put a reset in `@layer reset`, never outside a
   layer, and don't restyle packaged elements in `theme`, `base` or `reset`. Check the contrast of new colors.
2. **Labels.** `appConfig.backend.labels.<group>.<key>`, or a component's `labels` prop for one place. The
   module copies labels and brand to `backend/config.generated.ts`, for emails and push: commit it, and
   deploy. Write them as plain values, because the module doesn't run app config.
3. **Translation.** `@nuxtjs/i18n` 10+, with the same keys under `backend` in each message file. English,
   German, Spanish, French and Russian are ready. Keep translated words out of app config, which wins in
   every language. Pass the files to the emails: `email: { messages: { pt }, locales }` in `defineBackend`.
   The `prefix` strategy isn't supported.
4. **A slot** replaces one region in one place, such as `plan-action` of `<PricingTable>`. Handle every
   case of the region.
5. **A part** replaces it everywhere: `app/components/PricingPlanCard.vue`, with its props typed by
   `#backend/parts`. Its packaged CSS goes with it. `npx nuxt-backend doctor` lists the parts you replaced.
6. **A page.** `backend.pages` in `nuxt.config` moves one (`pricing: '/plans'`) or turns it off (`false`). A page
   of your own at the same address replaces it; a catch-all doesn't. Keep the name `code` in
   `app/pages/r/[code].vue`. Link with `usePagePath('pricing')`, which is `null` when the page is off.
7. **The composables**, for all the markup: `usePricingTable()`, `useLoginFlow()` and the others, with
   `v-bind="table.bind.planAction(plan)"` or `v-bind="flow.bind.submit"`. Read `bind` in the template, not a
   copy from `setup`. `#backend/a11y` has `useActionState`, `useFocusReturn` and `useLiveRegion`.
8. **Eject.** `npx nuxt-backend eject <Part>`, `page:<key>` or `email:<name>` copies the source. A moved page
   lands at its original address, and an email may need adding to `email: { templates }`: the command says so.
   `npx nuxt-backend upgrade --diff <name>` shows what changed since. Nothing edits the copy for you.

`backend: { css: false }` loads no package CSS but what hides words meant for screen readers. The markup, `data-*` attributes and accessibility stay.

## Keep it accessible

A slot, a part or a page of yours takes over that region's accessibility:

- Name every button with words, and put repeated ones in a group with a name.
- Keep the focus on a busy button with `aria-disabled`, not `disabled`, and say what it waits for.
- Announce loading and empty with `role="status"`, and a failure with `role="alert"`.
- Tie an error to its field with `aria-invalid` and `aria-describedby`.

See https://nuxt-backend.dev/docs/build/ui/accessibility, and
https://nuxt-backend.dev/docs/reference/components/parts for the names of the parts. The legal pages are
drafts, not legal advice: leave their `disclaimer` label until a lawyer has reviewed them.

## Tasks

<!-- generated:tasks -->
- [Build the app shell](https://nuxt-backend.dev/docs/build/ui/app-shell): Wrap your pages in `<AppShell>`: a header with your brand, the workspace, notifications and the account, and the notices every page should show.
- [Show parts of a page to the right people](https://nuxt-backend.dev/docs/build/ui/gate): Show a button or a section only to people who are signed in, hold a role, or have a plan that includes it, and something else to everyone else.
- [Restyle with tokens](https://nuxt-backend.dev/docs/build/ui/customize/tokens): Give every packaged page and component your colors, corners, fonts and shadows with a few CSS variables, and style any element through its data attributes.
- [Change copy and labels](https://nuxt-backend.dev/docs/build/ui/customize/labels): Change any word the packaged pages, emails and notifications show, with your own text in app config. Set the brand and the plan descriptions there too. Reach for `useLabels()`.
- [Translate the UI](https://nuxt-backend.dev/docs/build/ui/customize/translation): Show every packaged page, email and notification in your visitor's language with @nuxtjs/i18n. English, German, Spanish, French and Russian are ready. Reach for `useLabels()`.
- [Replace a part or a page](https://nuxt-backend.dev/docs/build/ui/customize/parts): Put your own component in place of one region of the packaged UI, in one spot or everywhere, or replace a whole page.
- [Build on the composables](https://nuxt-backend.dev/docs/build/ui/customize/headless): Write all the markup yourself, with any UI library, and keep the state, the actions and the accessibility attributes of the packaged UI.
<!-- /generated:tasks -->

## The API

[references/api.md](references/api.md) lists the composables of this area with their doc
comments' first sentences. Labels: https://nuxt-backend.dev/docs/build/ui/customize/labels, and
translation: https://nuxt-backend.dev/docs/build/ui/customize/translation.
