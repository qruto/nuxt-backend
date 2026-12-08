---
title: What's new in 0.7
description: "0.7.0 sells through Stripe Managed Payments, Dodo Payments or Creem beside Polar, with the billing flows checked on Stripe's and Dodo's own sandboxes: plan changes at the end of the period, credits that follow the subscription, trial and win-back emails, refunds that fail after they succeeded, and doctor checks for each adapter. It needs Convex 1.49."
kind: landing
related:
  - /docs/start/feature-map
  - /docs/start/roadmap
  - /docs/ship/releases/upgrade
navigation:
  title: Overview
  icon: i-lucide-newspaper
---

`0.7.0` sells through a merchant of record beside Polar: [Stripe Managed Payments, Dodo Payments or Creem](/docs/services/merchants). Set `BILLING_PROVIDER`, give `setupBilling` the provider's product ids, and the same catalog, `useBilling`, credits, quotas, checkout, portal and plan changes run on it. `0.6` shipped the adapters as a preview. For `0.7` the billing flows ran on Stripe's and Dodo's own sandboxes, and what those runs turned up is fixed. The adapters stay experimental: Creem has not run against a Creem test store yet, and Dodo's renewals and the trials have not run live. The [Feature map](/docs/start/feature-map) lists every feature with its status, and the [Changelog](/docs/ship/releases/changelog) every change. What the release brings:

- **[Stripe, Dodo and Creem beside Polar](/docs/services/merchants).** One setting moves checkout, the portal, plan changes, credits, packs, refunds and invoices to the merchant you choose. [What stays on Polar](/docs/services/merchants#what-stays-on-polar) lists the rest, each with what the app does instead.
- **[Plan changes](/docs/services/merchants#plan-changes-refunds-and-the-return-page).** On Stripe and Dodo a change can wait for the end of the period, through the provider's own schedule, and be taken back, and `useBilling().pendingChange` reads it back from the provider. A change made at once applies only once its invoice is paid.
- **[Credits](/docs/services/merchants#how-credits-work-here).** A switch from monthly to yearly grants the yearly credits. A plan's credits end with its subscription and lapse while a payment is past due, as on Polar; packs stay.
- **Subscriptions and trials.** A subscription's start, cancellation, failed renewal and end are recorded as on Polar, so the trial-ending and win-back emails, the in-app notices and the funnel's trial step work on every provider. Dodo trials count, so one trial per owner holds there too. The EU withdrawal button cancels through the adapter, and the settings page hides Pause where the provider cannot pause until a date.
- **Refunds and gifts.** A refund that fails after it succeeded opens its order again and gives back the credits it took. A refund the provider declines is refused as `refund_refused`. A gift of a pack keeps the credits it was bought with.
- **[The tools](/docs/reference/cli/diagnostics).** `doctor` warns when a Polar product's price or credits drift from the catalog, and checks each adapter's product ids, key, promotions and usage billing. The legal pages name the merchant the app sells through.
- **Convex 1.49.** The package needs `convex` 1.49 or later, and its workflow and workpool components move to 0.5. A deployment that runs `0.7` cannot go back to `0.6`.

Development runs on the providers' own test modes, with nothing simulated: Polar's sandbox, Resend's test addresses and the Convex AI Gateway ([Develop on real sandboxes](/docs/develop/sandboxes)). A feature the Feature map marks **Planned** arrives in the next minor release, and its page already describes it as it will ship.

## Upgrading from 0.6

Install the release with `convex` 1.49 or later (`npm install nuxt-backend@latest convex@latest`), then run `npx nuxt-backend upgrade` as for every release. Try it on a dev or preview deployment first: once a deployment runs it, the workpool has moved its queue to a new format and going back to `0.6` is not supported. An app that calls `workflow.list`, `listByName` or `listSteps` drops any cursor it kept, as they now page with Convex's own pagination. An app on Polar sees one new `doctor` warning, `billing-catalog-drift`. On Stripe, Dodo and Creem, a past-due subscription now loses its plan's credits until it is paid, and a plan change made at once waits for its invoice. The [Upgrade page](/docs/ship/releases/upgrade) has each step, and the [Changelog](/docs/ship/releases/changelog) each change.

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
