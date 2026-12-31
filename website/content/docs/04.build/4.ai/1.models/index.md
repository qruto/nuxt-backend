---
title: Choose a model
description: "Call a model from any provider by its name, charge for what each call cost, and set limits: per workspace, per day, and for the whole app."
kind: how-to
capability: ai
status: experimental
api: /docs/reference/api/ai
source: src/convex/ai/models.ts
navigation:
  title: Models
  icon: i-pixelarticons-cpu
---

You name a model as `provider/model`, such as `openai/gpt-5-mini` or `anthropic/claude-sonnet-5.6`. The same code works for all of them, so you can switch by changing the name.

## Name a model

Set a default for the app, and another one where you need it:

```ts [backend/backend.ts]
export const backend = defineBackend({
  ...config,
  billing: { catalog, products },
  ai: { model: 'openai/gpt-5-mini' },
})
```

```ts [backend/ideas.ts]
import { generateText } from 'ai'
import { v } from 'convex/values'
import { backend } from './backend'

export const summarize = backend.ai.meteredAction({
  meter: 'credits',
  cost: { estimate: 20, creditsPerUsd: 100, round: 'up', minimum: 1 },
  model: 'anthropic/claude-sonnet-5.6',
  args: { text: v.string() },
  returns: v.string(),
  handler: async (ctx, { text }) => {
    const { text: summary } = await generateText({ model: ctx.model(), prompt: `Summarize: ${text}` })
    return summary
  },
})
```

`ctx.model()` gives you a model for the [AI SDK](https://ai-sdk.dev), so all of its functions work: tools, structured output, several steps. `ctx.model('google/gemini-2.5-flash')` calls another one in the same run.

You can also pass a model from any AI SDK provider package, with your own key. Such a model doesn't say what it cost, so [price it by tokens](/docs/build/ai/metered-actions#token-pricing).

A name that isn't `provider/model` stops your deploy. A model that can't be reached is refused before anything is charged. Convex lists [the models it serves](https://docs.convex.dev/ai-gateway/models).

[AI gateway](/docs/build/ai/models/gateway) explains how a call reaches the provider, who sends you the bill, and what to set up.

## Charge what a call cost

The price of a call varies, so you can charge what the model cost, plus your margin:

```ts
cost: { estimate: 20, creditsPerUsd: 100, round: 'up', minimum: 1 }
```

| Key | What it does |
|---|---|
| `estimate` | Credits reserved before the run, and the most it can cost. Set it high: the rest goes back. |
| `creditsPerUsd` | Your price: how many credits for one dollar of model cost. |
| `round`, `minimum` | Whole credits, and the least a run costs. |
| `prices` | [Token prices](/docs/build/ai/metered-actions#token-pricing) for models that don't report their cost. |

The whole estimate is charged if a call doesn't say what it cost and has no price, or if its provider didn't count the tokens. So a call is never free by accident. If every model call in a run fails, all the credits go back. You still pay the provider for the tokens it used.

This needs a meter that counts amounts, which is what `meters: { credits: {} }` in your catalog gives you.

## Budgets and costs

Credits already limit what a workspace spends. These limits protect you as well:

| Limit | Set it with | When it is reached |
|---|---|---|
| Calls per workspace | [`limits: { ai }`](#limit-calls) | `rate_limited` |
| Credits per workspace and day | [`ai: { budget }`](#cap-spend-per-window) | `rate_limited` |
| Dollars per day, for the whole app | [`ai: { spendLimit }`](#cap-the-daily-spend) | All AI pauses until midnight UTC |
| Dollars at the gateway | [Its own settings](/docs/build/ai/models/gateway#cap-what-the-gateway-spends) | The gateway refuses calls |

### Limit calls

Each workspace may make 30 AI calls a minute, and at most 10 of them at once (the burst). Change that, or add a limit of your own and name it in an action's `limit`:

```ts [backend/backend.ts]
limits: {
  ai: { kind: 'token bucket', rate: 60, period: 60_000 },
  imageGen: { kind: 'fixed window', rate: 5, period: 60_000 },
},
```

To show in the page what a workspace has left, use [`useRateLimit('ai')`](/docs/ship/security/rate-limits#show-the-limit-before-the-call).

### Cap spend per window

Set the budget, the daily limit for the whole app and the low-balance threshold in the `ai` key:

```ts [backend/backend.ts]
import { DAY, defineBackend } from 'nuxt-backend/server'

export const backend = defineBackend({
  ...config,
  billing: { catalog, products },
  ai: {
    budget: { units: 500, period: DAY },
    spendLimit: { usdPerDay: 20 },
    credits: { lowBalanceThreshold: 50 },
  },
})
```

`budget` is the most credits one workspace can spend in a period, even if it has more. While a call runs, its whole estimate counts, and what it didn't spend goes back to the budget. Make the budget at least as large as your largest estimate, or that call can never run.

Jobs have [a budget of their own](/docs/build/ai/jobs/priority#cap-what-an-owner-spends-per-day).

### Cap the daily spend

`spendLimit` is the most your whole app may cost you in one day, in dollars. When it is reached, the app pauses AI, records `ai.spend_limit_reached`, and raises an [alert](/docs/operate/monitoring#alerts). At midnight UTC, AI starts again by itself.

It counts what the gateway reports: actions, streams, chat, jobs, document search and the content checks a model makes. Calls with your own provider key report nothing, so they don't count. Neither does what Azure checks: set a budget there. Calls that are already running when the limit is reached still finish, so a day can end a little above it.

An administrator can switch AI on again by hand the same day. The limit works again the next day, whatever was switched by hand before.

A public demo (`BACKEND_ENVIRONMENT=sandbox`) refuses all AI until you set a `spendLimit`.

### React to a low balance

With `lowBalanceThreshold`, the workspace's activity shows `billing.credits_low` when its balance falls to that number or below it, and its owners and admins are [notified](/docs/build/email/notifications). To run code of your own, use the [hooks](/docs/reference/backend/hooks) `credits:low` and `credits:exhausted`. Each runs once, when the line is crossed. On the page, people see [a notice and a way to buy more](/docs/build/billing/credits).

Metered actions, streams, chat, document search and jobs all count. Credits you take yourself with `spendCredits` don't.

### See what it cost

- **Per person,** in the **Costs** tab of the [admin console](/docs/build/auth/admin), for the last 90 days.
- **Per customer,** as usage at your billing provider.
- **Per model,** on the dashboard of your gateway.

If the log says `ai.cost_over_reservation`, raise that action's estimate. `ai.cost_unreported` means that a call had no price, or that its provider didn't count the tokens.

## Pause AI

Turn on **Pause AI** in the **Flags** tab of the admin console. Every AI call is refused at once, without a deploy, and people read "AI features are paused for now. Try again later." New jobs are refused too, and waiting ones stay in line. Nothing is charged.

The switch also stops [content checks](/docs/build/ai/content-safety): what needs one is refused, not let through. It doesn't stop calls that your code makes without `backend.ai`.

## Pin inference to the EU

If prompts must be processed in the EU, say so:

```ts [backend/backend.ts]
ai: { model: 'anthropic/claude-sonnet-5.6', inferenceRegion: 'eu' },
```

All calls then go through the Vercel AI Gateway with a fixed EU region, which needs its key. Convex's gateway offers no region (checked on 2026-11-08). A model that nobody serves in the EU is refused. If a call reports that it ran somewhere else, the log says `ai.region_mismatch`.

::warning
This covers the model call only. Your data stays in your deployment's own [region](/docs/build/data/convex), and the gateway keeps its logs by its own rules. [Privacy, GDPR and cookies](/docs/ship/compliance/privacy) lists who processes what.
::

## Have providers keep nothing

By default, a provider may keep prompts and answers for a while, for example to look for abuse. If yours mustn't be kept, say so:

```ts [backend/backend.ts]
ai: { model: 'anthropic/claude-sonnet-5.6', zeroDataRetention: true },
```

Every call then goes only to providers that promise to keep nothing (the industry calls this zero data retention). If nobody serves a model on those terms, the call is refused and costs nothing. One call can't switch the setting off.

| Call | Goes through |
|---|---|
| Text, chat, embeddings, content checks | Your usual [gateway](/docs/build/ai/models/gateway) |
| Images, video, speech, transcription | Always Vercel's gateway, as Convex's has no such setting for them |

Vercel's gateway needs a paid plan or credits you bought there ([Vercel's terms](https://vercel.com/docs/ai-gateway/security-and-compliance/zdr)). It skips provider keys that you added to it, unless you marked them as keeping nothing. A few models always keep data, such as Claude Fable, so they are refused. You can combine the setting with `inferenceRegion`.

::warning
The setting covers these two gateways only. A model with your own provider key, a [moderation provider](/docs/build/ai/content-safety/providers) and a tool that a provider runs, such as web search, keep to their own rules. A provider may also cache a prompt for a short while. Your own deployment still stores chats, stream texts and job results ([how long](/docs/reference/backend/limits#windows-and-lifetimes)).
::

## Develop and test

Development calls real models, so it costs real money. Use a small model and a low limit.

In tests nothing is called. `nuxt-backend/test` answers every `provider/model` name with a stand-in that repeats the prompt and reports a fixed cost, so you need no key ([Test your functions](/docs/test/functions)).

## Related

- [AI gateway](/docs/build/ai/models/gateway): reach the models, and limit the bill.
- [Meter an AI action](/docs/build/ai/metered-actions): every option of a call.
- [Run generation jobs](/docs/build/ai/jobs): for calls that take long.
- [Roll out features and pause services](/docs/operate/flags): the other switches.
