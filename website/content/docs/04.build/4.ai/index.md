---
title: "AI features"
description: "Build features on any AI model and sell them for credits: streamed answers, long generations in a queue, chat, content checks and labels. A run that fails costs the person nothing."
kind: landing
capability: ai
status: experimental
playground: /playground/strips
api: /docs/reference/api/ai
source: src/convex/ai/index.ts
navigation:
  title: Overview
  icon: i-pixelarticons-compass
---

Every call to an AI model costs you money, so the people who use your app pay for AI features with credits. They buy credits, each call spends some, and a call that fails gives them back. You write the prompt and what happens with the answer:

```ts [backend/captions.ts]
import { generateText } from 'ai'
import { v } from 'convex/values'
import { backend } from './backend'

export const write = backend.ai.meteredAction({
  meter: 'credits',
  cost: 2,
  model: 'openai/gpt-5-mini',
  args: { idea: v.string() },
  returns: v.string(),
  handler: async (ctx, { idea }) => {
    const { text } = await generateText({ model: ctx.model(), prompt: `One caption for a comic strip about: ${idea}` })
    return text
  },
})
```

The call runs only for a member of a workspace that has enough credits. The balance on the page updates live.

::note
AI is [experimental](/docs/operate/releases/stability): how calls are metered may still change in a minor release.
::

## Turn it on

AI builds on [billing](/docs/build/billing/setup), because it spends credits. Install the AI SDK and add the `ai` key:

```bash
npm install ai @convex-dev/ai-sdk-provider
```

```ts [backend/backend.ts]
import { defineBackend } from 'nuxt-backend/server'
import catalog from './billing.catalog'
import { products } from './billing.generated'
import { config } from './config.generated'

export * from 'nuxt-backend/api'

export const backend = defineBackend({
  ...config,
  billing: { catalog, products },
  ai: { model: 'openai/gpt-5-mini' },
})

export const { user, member, admin } = backend.functions
```

On a paid Convex plan there is no key to set, because calls go through Convex's own gateway. On any other plan you need a key for the [Vercel AI Gateway](/docs/build/ai/models/gateway). `npx nuxt-backend doctor` tells you whether your models can be reached.

## Pick what you build

What you show, and how long it takes to make, decides what to use:

| You want | Use |
|---|---|
| One answer, in a few seconds | [A metered action](/docs/build/ai/metered-actions) |
| Text that appears word by word | [A stream](/docs/build/ai/streaming) |
| Images, or anything that takes longer | [A job](/docs/build/ai/jobs) |
| A conversation | [A chat](/docs/build/ai/chat), which can also [search documents](/docs/build/ai/chat/knowledge-search) |

## What happens on each call

Every call goes through four steps ([the checks in detail](/docs/build/ai/metered-actions#what-happens-on-each-call)):

1. **Check.** The person is signed in and belongs to the workspace that pays. AI isn't paused, and no limit is reached.
2. **Reserve.** The credits come off the balance, so two calls at once can't spend the same ones.
3. **Run.** Your code calls the model.
4. **Settle.** A call that worked is charged. One that failed gives everything back.

The workspace pays, or the person if you [bill each person](/docs/build/billing/setup#bill-each-person).

In development you call the same models as in production, at their real price. Only the credits cost nothing, because you buy them in your billing sandbox. Your [tests](/docs/build/ai/models#develop-and-test) call no model at all.

## Before you launch

Work through this list before people can spend real money:

- Push your catalog to production: `npx nuxt-backend billing sync --prod --yes`.
- Set a spending limit [at the gateway](/docs/build/ai/models/gateway#cap-what-the-gateway-spends) and one [for each day](/docs/build/ai/models#cap-the-daily-spend).
- Decide how you [check content](/docs/build/ai/content-safety) and what you do about [reports](/docs/ship/compliance/moderation).
- [Label what a model made](/docs/build/ai/provenance). EU law has asked for it since 2026-08-02 ([what it says](/docs/ship/compliance/ai-transparency), which is not legal advice).
- Run `npx nuxt-backend doctor --prod`.
- Find the [switch](/docs/build/ai/models#pause-ai) that stops all AI at once.

## What you get

Generated from the code, each name linked to its reference:

::what-you-get{area="ai"}
::

## In this section

::card-group
  :::card{icon="i-pixelarticons-cpu" title="Choose a model" to="/docs/build/ai/models"}
  Name a model, set your price, and limit what is spent.
  :::

  :::card{icon="i-pixelarticons-coin" title="Meter an AI action" to="/docs/build/ai/metered-actions"}
  One call, paid in credits.
  :::

  :::card{icon="i-pixelarticons-message-processing" title="Stream a response" to="/docs/build/ai/streaming"}
  Text as the model writes it, which survives a reload.
  :::

  :::card{icon="i-pixelarticons-kanban" title="Run generation jobs" to="/docs/build/ai/jobs"}
  Long work in a fair queue, with a place in line and a progress bar.
  :::

  :::card{icon="i-pixelarticons-clapperboard" title="Make video and speech" to="/docs/build/ai/jobs/media"}
  Videos, voices that read a text, and recordings turned into text.
  :::

  :::card{icon="i-pixelarticons-message-text" title="Add chat" to="/docs/build/ai/chat"}
  Conversations that are kept, and answers from your own documents.
  :::

  :::card{icon="i-pixelarticons-alert" title="Keep content safe" to="/docs/build/ai/content-safety"}
  Check what people write and upload, and let them report things.
  :::

  :::card{icon="i-pixelarticons-label" title="Label AI-generated content" to="/docs/build/ai/provenance"}
  A mark inside each image, and a label people can see.
  :::
::

## Not included

- **Agents that use your app.** An endpoint for people's own AI agents is on the [roadmap](/docs/start/roadmap#service-app-features). For agents that help you build, see [Build with a coding agent](/docs/start/agents).
- **Your prices.** The package records what a call cost you. You decide what to charge for it.
