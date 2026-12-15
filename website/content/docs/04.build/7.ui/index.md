---
title: "Pages and components"
description: "Your app has its sign-in, pricing, settings, profile and admin pages from the first day. Change their colors, words or whole layout when you want to."
kind: landing
playground: /playground/pricing
navigation:
  title: Overview
  icon: i-lucide-compass
---

Install the module, and your app already has pages to sign in, buy a plan, manage a workspace and edit a profile. There is nothing to write. See them in the demo: [pricing](/playground/pricing), [settings](/playground/settings), [profile](/playground/profile), [security](/playground/security) and [gifts](/playground/gifts).

Each page is built from components that you can also place in pages of your own. And each component runs on a composable, so you can write all the markup yourself when you need to.

## In this section

::card-group
  :::card{icon="i-lucide-layout-template" title="Packaged pages" to="/docs/build/ui/pages"}
  Every page you get, and how to move one or turn it off.
  :::

  :::card{icon="i-lucide-panel-top" title="Build the app shell" to="/docs/build/ui/app-shell"}
  A header with your brand, the workspace, notifications and the account, and notices below it.
  :::

  :::card{icon="i-lucide-door-open" title="Show parts of a page to the right people" to="/docs/build/ui/gate"}
  A button for paying members, an offer for everyone else.
  :::

  :::card{icon="i-lucide-accessibility" title="Accessibility" to="/docs/build/ui/accessibility"}
  What the components promise people with a keyboard or a screen reader.
  :::

  :::card{icon="i-lucide-palette" title="Customize" to="/docs/build/ui/customize"}
  Seven ways to change the look, the words and the markup, from the lightest.
  :::
::

## Good to know

- **The pages never offer what your backend would refuse.** A member who can't manage billing sees no checkout button, and a signed-out visitor sees a sign-in link. Your functions still check every call.
- **Prices come from your billing catalog.** The pricing page shows what checkout charges.
- **Private pages stay private.** They are kept out of search engines and caches ([Caches](/docs/build/ui/pages#caches)).
- **No UI library is needed,** and any of them works beside these components.
- **Only what you use is loaded.** Each component brings its own CSS, and `css: false` removes it.

## The inventory

Everything the package has for this part of your app, with a link to the reference of each:

::what-you-get{area="ui"}
::
