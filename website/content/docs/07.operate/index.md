---
title: Monitor production
description: "Where to look once real people use your app: what is up, what failed, what it costs, and what to do about it."
kind: how-to
capability: hosting
related:
  - /docs/operate/monitoring
  - /docs/operate/runbooks
  - /docs/operate/troubleshooting
navigation:
  title: Overview
  icon: i-lucide-radar
---

Two things are worth setting up before your first real visitor: [error reports and an uptime check](/docs/operate/monitoring). They tell you about a problem before your customers do. Everything else on this page already runs.

| You want to know | Look at |
|---|---|
| Is the app up? | An uptime check on [`/api/backend/health`](/docs/operate/monitoring#the-health-endpoint) |
| What failed, and for how many people? | [Error reports](/docs/operate/monitoring#what-gets-reported) in Sentry |
| Is everything set up right? | `npx nuxt-backend doctor --prod` |
| What did the backend log? | **Logs** in the Convex dashboard. Search for a [log code](/docs/operate/troubleshooting#log-codes) |
| Did a payment or an email event arrive? | The **Webhooks** tab of the [admin console](/docs/build/auth/admin) |
| Who did what? | The **Activity** tab, the [activity trail](/docs/build/auth/admin/audit-log) |
| What does AI cost? | The **Costs** tab ([AI cost per person](/docs/operate/monitoring#ai-cost-per-person)) |
| What does Convex cost? | **Usage** in the Convex dashboard. Set [a warning](/docs/operate/monitoring#alerts) |

Run `doctor --prod` after every change to production's variables. It reads the deployment and opens the live site ([Check production](/docs/test/doctor#check-production)).

## When something is wrong

1. **Stop the damage.** An administrator can [pause sign-ups, checkout or AI](/docs/operate/flags#kill-switches), or put up a maintenance notice, without a deploy.
2. **Find your case** in [Respond to incidents](/docs/operate/runbooks). Each one is a short list of steps.
3. **Look up the message** in [Troubleshooting](/docs/operate/troubleshooting).

## In this section

::card-group
  :::card{icon="i-lucide-activity" title="Errors and uptime" to="/docs/operate/monitoring"}
  Reports from the browser, the server and the backend, alerts, and the health endpoint.
  :::

  :::card{icon="i-lucide-toggle-right" title="Flags and kill switches" to="/docs/operate/flags"}
  Show a feature to some people first, and switch a whole service off.
  :::

  :::card{icon="i-lucide-siren" title="Respond to incidents" to="/docs/operate/runbooks"}
  Steps for webhooks that fail, a secret that leaked, a provider that is down.
  :::

  :::card{icon="i-lucide-repeat" title="Replay webhooks" to="/docs/operate/replay"}
  Get a payment or an email event back after it was missed.
  :::

  :::card{icon="i-lucide-database-backup" title="Back up and restore" to="/docs/operate/backup"}
  Keep a copy of your data, and go back to it.
  :::

  :::card{icon="i-lucide-life-buoy" title="Troubleshooting" to="/docs/operate/troubleshooting"}
  Fixes by what you see, every log code, and where to ask.
  :::

  :::card{icon="i-lucide-package-check" title="Releases" to="/docs/operate/releases"}
  What changed, what stays stable, and how to upgrade.
  :::
::

## Related

- [Production checklist](/docs/ship/checklist): what to check before the first visitor.
- [Diagnostics](/docs/reference/cli/diagnostics): every finding of `doctor`.
- [Capabilities](/docs/start/concepts/capabilities#what-powers-each): the provider behind each capability, with its own page.
