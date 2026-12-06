---
title: What's new in 0.7
description: "0.7.0 makes selling through Stripe Managed Payments and Dodo Payments hold up end to end, checked on their own sandboxes: plan changes at the end of the period, credits that follow the subscription, refunds that fail after they succeeded, and doctor checks for the catalog and each adapter."
kind: landing
related:
  - /docs/start/feature-map
  - /docs/start/roadmap
  - /docs/ship/releases/upgrade
navigation:
  title: Overview
  icon: i-lucide-newspaper
---

`0.7.0` takes selling through a merchant of record other than Polar from built to checked: the billing flows ran on Stripe's and Dodo's own sandboxes, and what those runs turned up is fixed. The [Feature map](/docs/start/feature-map) lists every feature with its status, and the [Changelog](/docs/ship/releases/changelog) every change. What the release brings:

- **[Plan changes](/docs/services/merchants#plan-changes-refunds-and-the-return-page).** On Stripe and Dodo a change can wait for the end of the period, through the provider's own schedule, and be taken back, and `useBilling().pendingChange` reads it back from the provider. A change made at once applies only once its invoice is paid.
- **[Credits](/docs/services/merchants#how-credits-work-here).** A switch from monthly to yearly grants the yearly credits. A plan's credits end with its subscription and lapse while a payment is past due, as on Polar; packs stay.
- **Refunds and gifts.** A refund that fails after it succeeded opens its order again and gives back the credits it took. A refund the provider declines is refused as `refund_refused`. A gift of a pack keeps the credits it was bought with.
- **[The tools](/docs/reference/cli/diagnostics).** `doctor` warns when a Polar product's price or credits drift from the catalog, and checks each adapter's product ids, key, promotions and usage billing. The legal pages name the merchant the app sells through.

Development runs on the providers' own test modes, with nothing simulated: Polar's sandbox, Resend's test addresses and the Convex AI Gateway ([Develop on real sandboxes](/docs/develop/sandboxes)). A feature the Feature map marks **Planned** arrives in the next minor release, and its page already describes it as it will ship.

## Upgrading from 0.6

Run `npx nuxt-backend upgrade` as for every release: no name changes, and no data migrates. An app on Polar sees one new `doctor` warning, `billing-catalog-drift`. On Stripe, Dodo and Creem, a past-due subscription now loses its plan's credits until it is paid, and a plan change made at once waits for its invoice. The [Changelog](/docs/ship/releases/changelog) lists each change.

## What waits for a later release

`0.7.0` still serves client apps. The features a service platform needs (API keys, outgoing webhooks, an MCP endpoint for your users' agents, and deeper workspaces with custom roles) arrive together in a later release. The [Roadmap](/docs/start/roadmap) says why each one waits.

## Experimental

A few parts may still change shape in a minor release of the `0.x` line, without the deprecation cycle: selling through Stripe, Dodo and Creem, metered AI (`nuxt-backend/ai`), the monitoring helpers for your own actions, the test helpers and the backend mock, plan quotas, the gift form and the dev inbox. Creem has not run against a Creem test store yet. Their pages carry the Experimental chip, and [the experimental tier](/docs/ship/releases/stability#the-experimental-tier) lists each name.

## In this section

::card-group
  :::card{icon="i-lucide-history" title="Changelog" to="/docs/ship/releases/changelog"}
  Every release, newest first: what changed and what broke.
  :::

  :::card{icon="i-lucide-shield-check" title="Stability" to="/docs/ship/releases/stability"}
  What a version number promises, and which parts are still experimental.
  :::

  :::card{icon="i-lucide-badge-check" title="Verify a release" to="/docs/ship/releases/verify"}
  Check npm's provenance, the attested tarball and its SBOM before you upgrade.
  :::

  :::card{icon="i-lucide-arrow-up-circle" title="Upgrade to a new version" to="/docs/ship/releases/upgrade"}
  Install a release, repair the scaffold and migrate the package's data in one command.
  :::
::
