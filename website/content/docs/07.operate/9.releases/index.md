---
title: What's new in 0.7
description: "Version 0.7 configures the whole backend in one file, puts every function under one name, and keeps the same billing records with every provider. What that means for you, and where the details are."
kind: landing
related:
  - /docs/start/feature-map
  - /docs/start/roadmap
  - /docs/operate/releases/upgrade
navigation:
  title: Overview
  icon: i-lucide-newspaper
---

Version 0.7 makes the package smaller to learn. Coming from 0.6? The [Upgrade page](/docs/operate/releases/upgrade#from-06-to-070) has the steps.

## What changed

- **One file.** Everything is configured in `backend/backend.ts`, with one call to [`defineBackend`](/docs/reference/configuration/project-files). Before, each part had a file of its own.
- **One place for functions.** Every function that comes with the package is `api.backend.<name>`. You don't re-export them any more.
- **Billing works the same everywhere.** Plans, orders and credits are kept in your own deployment, whether you sell through [Polar, Stripe, Dodo or Creem](/docs/build/billing/providers). Two requests at the same moment can't spend the same credit.
- **An idle app makes far fewer function calls:** about 11,700 a month, where 0.6 made about 200,000. They count towards your [Convex plan](/docs/build/data/convex#costs-and-limits).

The [Changelog](/docs/operate/releases/changelog) has every change, and the [Feature map](/docs/start/feature-map) every feature.

## Before you upgrade

- 0.7 keeps no old names. Read the steps first, and plan some time for the edits.
- You can't go back to 0.6 once production runs 0.7. [Make a backup](/docs/operate/backup), and try it on a dev deployment first.

After 0.7, a name that changes keeps working for at least one more minor version ([Stability](/docs/operate/releases/stability#deprecation)). Features marked **Experimental** can change sooner. [The experimental tier](/docs/operate/releases/stability#the-experimental-tier) lists them.

## In this section

::card-group
  :::card{icon="i-lucide-history" title="Changelog" to="/docs/operate/releases/changelog"}
  Every release, newest first: what changed and what broke.
  :::

  :::card{icon="i-lucide-shield-check" title="Stability" to="/docs/operate/releases/stability"}
  What a version number promises, and which parts can still change.
  :::

  :::card{icon="i-lucide-badge-check" title="Verify a release" to="/docs/ship/security/supply-chain#verify-a-release"}
  Check that the package you installed was built from its source.
  :::

  :::card{icon="i-lucide-arrow-up-circle" title="Upgrade to a new version" to="/docs/operate/releases/upgrade"}
  Install a release, then let one command update your files and your data.
  :::
::
