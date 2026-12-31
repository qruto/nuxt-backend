---
title: Run generation jobs
description: "Put long AI work in a queue. Each person sees their place in line and the progress, a job that fails gives the credits back, and a deploy doesn't interrupt it."
kind: how-to
status: experimental
capability: jobs
navigation:
  title: Overview
  icon: i-pixelarticons-kanban
---

Drawing a comic strip takes several model calls and a few minutes. That is too long for one request.

A job does the work in steps, in the background. It waits its turn in a line, shows its progress, and goes on where it was after a deploy. If it fails, the person gets their credits back.

## Set up the queue

Your app has one queue, in `backend/jobs.ts`:

```ts [backend/jobs.ts]
import { backend } from './backend'

export const jobs = backend.ai.defineQueue({ concurrency: 3 })

export const { getJob, cancelJob, getQueue, listJobs, setQueue, retryJob, discardJob, runQueue, billJob } = jobs
```

It needs the [`ai` key](/docs/build/ai#turn-it-on) in `defineBackend`. Keep the file's name and the last line as they are: the queue finds its own functions there.

| Option | What it does |
|---|---|
| `concurrency` | How many jobs run at once in the whole app. `3` if you leave it out. |
| `perOwner` | How many run at once for one workspace. `1` if you leave it out. The others wait. |
| `tiers` | What each plan gets ([Priority](/docs/build/ai/jobs/priority)). |
| `models` | [How many calls a minute](/docs/build/ai/jobs/operate#model-limits) each model takes. |
| `stallAfter` | After how long without a sign of life a job counts as failed. 5 minutes if you leave it out. |
| `guest` | Lets a visitor [try once](/docs/build/ai/jobs/priority#guests) before they sign up. |
| `workflow` | A Workflow component of your own to run the jobs on. The package's if you leave it out. |

## Define a job

A job is a list of steps. This one draws a strip, one panel at a time:

```ts [backend/strips.ts]
import { generateText } from 'ai'
import { backendError } from 'nuxt-backend/server'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation } from './_generated/server'
import { backend, member } from './backend'
import { jobs } from './jobs'

export const render = jobs.define({
  meter: 'credits',
  cost: ({ panels }) => panels * 5,
  args: { stripId: v.id('strips'), idea: v.string(), panels: v.number() },
  handler: async (job, { stripId, idea, panels }) => {
    for (let panel = 1; panel <= panels; panel++) {
      await job.run(internal.strips.drawPanel, { stripId, idea, panel })
      await job.progress({ done: panel, total: panels, label: `Panel ${panel}` })
    }
  },
})
```

A step makes one model call. `ctx.storeImage` keeps the picture and [marks it as AI-made](/docs/build/ai/provenance), so it needs `provenance` in the `ai` key:

```ts [backend/strips.ts]
export const drawPanel = jobs.step({
  model: 'google/gemini-2.5-flash-image',
  args: { stripId: v.id('strips'), idea: v.string(), panel: v.number() },
  handler: async (ctx, { stripId, idea, panel }) => {
    const { files } = await generateText({
      model: ctx.model(),
      prompt: `Panel ${panel} of a comic strip about ${idea}. Flat colors, bold ink outlines.`,
      ...ctx.callSettings,
    })
    const image = files.find(file => file.mediaType.startsWith('image/'))
    if (!image) throw backendError('unavailable', { service: 'ai', reason: 'provider_refused' })
    const imageId = await ctx.storeImage(image, { inputs: [stripId] })
    await ctx.runMutation(internal.strips.savePanel, { stripId, panel, imageId })
  },
})
```

`savePanel` writes to a table of yours. A step can run more than once, so it replaces a panel instead of adding a second one:

```ts [backend/strips.ts]
export const savePanel = internalMutation({
  args: { stripId: v.id('strips'), panel: v.number(), imageId: v.string() },
  returns: v.null(),
  handler: async (ctx, { stripId, panel, imageId }) => {
    const row = await ctx.db.query('panels')
      .withIndex('by_strip_and_panel', q => q.eq('stripId', stripId).eq('panel', panel))
      .unique()
    if (row) {
      await backend.storage.release(ctx, row.imageId)
      await ctx.db.patch('panels', row._id, { imageId })
    }
    else {
      await ctx.db.insert('panels', { stripId, panel, imageId })
    }
    return null
  },
})
```

**In the job:**

- `job.run(step, args)` runs a step and gives you its result. A step that fails for a passing reason is [tried again](/docs/build/ai/jobs/operate#when-a-step-is-tried-again).
- `job.progress({ done, total, label })` updates the progress bar.
- What you return is the job's `result`. Keep it small, such as an id.

::warning
In the job itself, only start steps and report progress. Read data and call models in the steps. After a restart, the job's code runs again from the top and skips the finished steps, so it must always ask for the same steps in the same order. If you change the steps and deploy, the jobs of that kind that are running fail. To avoid that, add the new version under a new name, such as `renderV2`.
::

**In a step:**

- `ctx.model()` is the step's model. For the AI SDK's `generateImage`, use `ctx.image()`. Editing a picture works through [Vercel's gateway](/docs/build/ai/models/gateway#route-some-models-elsewhere) only.
- `ctx.video()`, `ctx.speech()` and `ctx.transcription()` are for [video and speech](/docs/build/ai/jobs/media).
- `ctx.callSettings` stops a call after the step's `timeout`, 3 minutes unless you set it, and leaves trying again to the queue.
- `ctx.job` has the job's `id`, its `owner` (the workspace that pays) and `userId` (who started it). Nobody is signed in while a step runs.
- Make one model call in each step. When a step is tried again, all of it runs again.

## Start a job

Start it in a mutation, together with the row it fills:

```ts [backend/strips.ts]
export const create = member.mutation({
  args: { idea: v.string(), panels: v.number() },
  returns: v.id('strips'),
  handler: async (ctx, { idea, panels }) => {
    const stripId = await ctx.db.insert('strips', { workspaceId: ctx.workspace.id, idea })
    const { jobId } = await jobs.enqueue(ctx, internal.strips.render, { stripId, idea, panels })
    await ctx.db.patch('strips', stripId, { jobId })
    return stripId
  },
})
```

`enqueue` checks the same things as a [metered action](/docs/build/ai/metered-actions#what-happens-on-each-call), and then the plan's [daily budget](/docs/build/ai/jobs/priority#cap-what-an-owner-spends-per-day). If it refuses, the whole mutation is undone: there is no strip, no job, and nothing is spent. A job is never refused because the line is long: it waits.

A job carries at most 64 KiB of arguments, about ten thousand words. Past that, `enqueue` throws `invalid_input` with `reason: 'oversized'`. Save a longer text or a file first, pass its id, and read it in a step.

### Jobs the app pays for

For content that belongs to everyone, such as examples on a demo page, add `{ billTo: 'app' }` as the last argument of `jobs.enqueue`. The job must be one with `meter: false`. Nobody has to be signed in, so your mutation decides who may start it. Its pictures belong to the app, not to a person.

## Follow it in the page

`useJob` follows a job by its id, live:

```vue [app/pages/strips/[id].vue]
<script setup lang="ts">
import { api } from '#backend/api'

definePageMeta({ auth: true })

const route = useRoute()
const { isAuthenticated } = useAuth()
const strip = useQuery(api.strips.get, () => (isAuthenticated.value ? { id: route.params.id as string } : 'skip'))
const job = useJob(() => strip.value?.jobId)
</script>

<template>
  <p v-if="job.status.value === 'queued'" aria-live="polite">
    Number {{ job.position.value ?? '100+' }} in line
  </p>
  <p v-else-if="job.status.value === 'running'" aria-live="polite">
    {{ job.progress.value?.label }}
    <progress :value="job.progress.value?.done ?? 0" :max="job.progress.value?.total ?? 1" />
  </p>
  <p v-else-if="job.status.value === 'failed'" role="alert">
    {{ job.error.value?.message }} Your credits are back.
  </p>
  <button v-if="job.canCancel.value" @click="job.cancel()">
    Cancel
  </button>
</template>
```

`strips.get` is a query of yours. [`useJob`](/docs/reference/nuxt/composables#usejob) also gives you the `result`, and [what a job is waiting for](/docs/build/ai/jobs/priority#show-the-place-in-line).

Every member of the workspace can see its jobs. The person who started one, and the workspace's owners and admins, can cancel it.

## What happens to a job

Each change of `status` decides what happens to the credits:

| The job | `status` | Credits |
|---|---|---|
| Waits | `queued` | Reserved |
| Starts | `running` | Charged |
| Ends | `done` | Stay charged |
| Is canceled while it waits | `canceled` | Given back |
| Is canceled while it runs | `canceled` | Stay charged, or [pay for what it made](/docs/build/ai/jobs/credits#charge-for-what-a-job-made). It stops after the current step |
| Fails | `failed` | Given back, also if some steps worked |

`error` says why a job failed:

| `code` | Reason | Why |
|---|---|---|
| `unavailable` | `provider_refused` | The model didn't answer after [up to 4 tries](/docs/build/ai/jobs/operate#when-a-step-is-tried-again), or a spending limit refused the call |
| `unavailable` | `stalled` | No sign of life for `stallAfter` |
| `unavailable` | `job_failed` | Your code threw |
| `invalid_input` | `content_blocked` | The model, or your [check](/docs/build/ai/content-safety#check-prompts), refused the content |

If your code throws a [`backendError`](/docs/build/data/read-write/errors), that is the error. Failed jobs wait in the [admin console](/docs/build/ai/jobs/operate#dead-letters), where you can run them again.

## Hear when a job ends

A job can end without your code: canceled, or stalled. The `job:ended` hook tells you about every end, so no row stays "drawing" forever:

```ts [backend/backend.ts]
import type { Id } from './_generated/dataModel'

export const backend = defineBackend({
  ...config,
  hooks: {
    'job:ended': async (ctx, { kind, status, args, retries }) => {
      if (kind !== 'strips:render') return
      const { stripId } = args as { stripId: Id<'strips'> }
      const strip = await ctx.db.get('strips', stripId)
      if (strip && (strip.run ?? -1) <= retries) await ctx.db.patch('strips', stripId, { status, run: retries })
    },
  },
})
```

`kind` is the job's file and name, so one hook serves them all. It runs as a mutation, once for each end. If it throws, only its own changes are undone. To call another service, schedule an action from it. `vJobEnd` from `nuxt-backend/ai` is that action's `args`.

An administrator can run a failed job again, and then you hear a second end. `retries` counts the runs, so keep the newest, as above. Credits are already taken care of. If the owner's account is erased, its jobs are deleted and the hook doesn't run.

From your own functions, `jobs.get(ctx, jobId)` reads a job and `jobs.cancel(ctx, jobId)` cancels it. Neither checks who is asking, so your function has to. A job that an [API key](/docs/build/data/api/endpoints#start-long-work) started has the key's id in `apiKey`.

## Good to know

- A step runs as a Convex action, so Convex stops it after 30 minutes, or after 10 in a file with `"use node"`.
- Image, video and voice models are alpha on Convex's gateway, so they may change (checked on 2026-12-31).
- Jobs share the package's workflow component with [email sequences](/docs/build/growth/engage/lifecycle-emails). To separate them, install and [mount](/docs/build/data/convex#add-a-component) `@convex-dev/workflow`, and pass `components.workflow` as `workflow`.

## Before you launch

Check that all of this is true:

- The price covers what a job costs you. Compare it with the [Costs tab](/docs/build/ai/jobs/credits#what-each-job-cost-you) after a few test runs.
- `models` lists every model your steps call, with a rate below your provider's limit.
- The gateway has a [spending limit](/docs/build/ai/models/gateway#cap-what-the-gateway-spends).
- What a model made has a [label people can see](/docs/build/ai/provenance#show-it-in-a-page).
- You know where the Queue tab is, and the [switch that stops AI](/docs/build/ai/models#pause-ai).

## Test it

Try it with `npx nuxt-backend dev` running. Start one strip and watch it draw. Start four from four accounts: with `concurrency: 3`, the fourth shows its place in line. Cancel one that waits, and its credits are back at once.

In a test, steps run against a stand-in model, with no waiting:

```ts [backend/strips.test.ts]
import { asUser, backendTest, drain, seedBilling, stubBilling } from 'nuxt-backend/test'
import { expect, test, vi } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'

const testApp = backendTest(schema, import.meta.glob('./**/*.ts'))

test('a strip draws to the end', async () => {
  vi.useFakeTimers()
  const provider = stubBilling()
  const t = testApp()
  const ada = await asUser(t)
  await seedBilling(t, ada.workspaceId!, { customer: true, credits: { credits: 50 } })
  const id = await ada.mutation(api.strips.create, { idea: 'A fox who wants to fly', panels: 4 })
  await drain(t, vi)
  const strip = await ada.query(api.strips.get, { id })
  expect(await ada.query(api.jobs.getJob, { jobId: strip!.jobId! })).toMatchObject({ status: 'done', charged: 20 })
  provider.restore()
  vi.useRealTimers()
})
```

The second `credits` is your meter's name in the catalog.

## In this section

::card-group
  :::card{icon="i-pixelarticons-speed-fast" title="Give plans priority" to="/docs/build/ai/jobs/priority"}
  Who goes first, how much each plan gets, and one free try for visitors.
  :::

  :::card{icon="i-pixelarticons-wallet" title="Charge for a job" to="/docs/build/ai/jobs/credits"}
  Set the price, charge for what was made, or run one for free.
  :::

  :::card{icon="i-pixelarticons-sliders-horizontal" title="Operate the queue" to="/docs/build/ai/jobs/operate"}
  Pause it, speed it up, and run failed jobs again.
  :::

  :::card{icon="i-pixelarticons-clapperboard" title="Make video and speech" to="/docs/build/ai/jobs/media"}
  Videos, voices that read a text, and recordings turned into text.
  :::

  :::card{icon="i-pixelarticons-wand" title="Build it step by step" to="/docs/start/tutorial/generate"}
  The tutorial builds a whole comic strip with a queue.
  :::
::

## Related

- [Meter an AI action](/docs/build/ai/metered-actions): for work that takes a few seconds.
- [Label AI-generated content](/docs/build/ai/provenance): what `ctx.storeImage` writes into a picture.
- [Run a durable workflow](/docs/build/data/jobs/workflows): long work that isn't AI.
