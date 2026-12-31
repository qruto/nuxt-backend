---
title: Background work
description: "Run work after the request is over: once and later, on a schedule, or many jobs a few at a time. Also cache a slow call, and see what the package runs by itself."
kind: how-to
capability: jobs
navigation:
  title: Background work
  icon: i-pixelarticons-clock
---

Some work shouldn't keep a person waiting: sending a digest, calling a slow service, cleaning up. To run a function a little later, schedule it from any mutation or action:

```ts [backend/strips.ts]
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation } from './_generated/server'
import { member } from './backend'

export const removeDraft = internalMutation({
  args: { id: v.id('strips') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    if (await ctx.db.get('strips', id)) await ctx.db.delete('strips', id)
    return null
  },
})

export const createDraft = member.mutation({
  args: { title: v.string() },
  returns: v.id('strips'),
  handler: async (ctx, { title }) => {
    const id = await ctx.db.insert('strips', { title, workspaceId: ctx.workspace.id, authorId: ctx.user.id })
    await ctx.scheduler.runAfter(60 * 60 * 1000, internal.strips.removeDraft, { id }) // in an hour
    return id
  },
})
```

If the mutation fails, nothing is scheduled. `runAt` takes a date instead of a delay. [Convex's guide](https://docs.convex.dev/scheduling/scheduled-functions) covers canceling.

## Which tool to use

`ctx.scheduler` runs one function, once. The other tools are for work that repeats, has several parts, or is too much at once:

| You want to | Use |
|---|---|
| Run one function later | `ctx.scheduler`, as above |
| Run something every day or every hour | [A schedule](#schedules) |
| Delete rows that are too old | [A retention rule](/docs/build/data/retention) |
| Do several steps that must all happen, with waits between them | [A workflow](/docs/build/data/jobs/workflows) |
| Run many jobs without starting them all at once | [A workpool](#many-jobs-a-few-at-a-time) |
| Avoid paying for the same slow call again | [A cached action](#cache-an-action) |
| Change rows that already exist | [A migration](/docs/build/data/jobs/migrations) |
| Run AI generations, in line and paid with credits | [Generation jobs](/docs/build/ai/jobs) |

Every run counts as a function call on your [Convex plan](/docs/build/data/convex#costs-and-limits), also when there is nothing to do. Don't run a job more often than you need.

## Schedules

Jobs that are the same for the whole app go in `backend/crons.ts`:

```ts [backend/crons.ts]
import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'

const crons = cronJobs()

crons.cron('send the weekly digest', '15 8 * * 1', internal.digest.send, {})
crons.interval('refresh exchange rates', { hours: 6 }, internal.rates.refresh, {})

export default crons
```

Times are in UTC. The functions must be internal ones, from `internalMutation` or `internalAction`. A job with a lot to do should work on a few hundred rows, then schedule itself for the rest.

### A schedule for each person

When people choose their own time, use Convex's [crons component](https://www.convex.dev/components/crons). Install `@convex-dev/crons`, and [mount it](/docs/build/data/convex#add-a-component):

```ts [backend/digest.ts]
import { Crons } from '@convex-dev/crons'
import { backendError } from 'nuxt-backend/server'
import { v } from 'convex/values'
import { components, internal } from './_generated/api'
import { user } from './backend'

const schedules = new Crons(components.crons)

export const setHour = user.mutation({
  args: { hour: v.number(), timeZone: v.string() },
  returns: v.null(),
  handler: async (ctx, { hour, timeZone }) => {
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw backendError('invalid_input', { field: 'hour' })
    const name = `digest:${ctx.user.id}`
    if (await schedules.get(ctx, { name })) await schedules.delete(ctx, { name })
    await schedules.register(ctx, { kind: 'cron', cronspec: `20 ${hour} * * *`, tz: timeZone }, internal.digest.sendTo, { userId: ctx.user.id }, name)
    return null
  },
})
```

Ask people for an hour or a day, as here, and never for the text of a schedule: a text that is too long uses up the memory.

Delete a person's schedule when their account is deleted, in the [`user:deleted`](/docs/reference/backend/hooks) hook.

## Many jobs, a few at a time

Twenty scheduled calls all start together. If the service you call allows only three at once, put them in a workpool, with Convex's [workpool component](https://www.convex.dev/components/workpool). It runs a few at a time, and can try again when one fails.

Give each kind of work a pool of its own, so that neither waits for the other: install `@convex-dev/workpool`, and [mount it](/docs/build/data/convex#add-a-component) with a name:

```ts [backend/convex.config.ts]
import workpool from '@convex-dev/workpool/convex.config'

app.use(workpool, { name: 'feedImports' })
```

Then create the pool, and add jobs to it from a mutation:

```ts [backend/imports.ts]
import { Workpool } from '@convex-dev/workpool'
import { backendError } from 'nuxt-backend/server'
import { v } from 'convex/values'
import { components, internal } from './_generated/api'
import { internalAction } from './_generated/server'
import { user } from './backend'

const pool = new Workpool(components.feedImports, { maxParallelism: 3 })

export const importFeed = internalAction({
  args: { feedId: v.string() },
  returns: v.number(),
  handler: async (_ctx, { feedId }) => {
    const response = await fetch(`https://feeds.example.com/${encodeURIComponent(feedId)}`)
    if (!response.ok) throw new Error(`The feed answered ${response.status}`)
    return (await response.text()).length
  },
})

export const importFeeds = user.mutation({
  args: { feedIds: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, { feedIds }) => {
    if (feedIds.length > 20) throw backendError('invalid_input', { field: 'feedIds', message: 'Import up to 20 feeds at once.' })
    await pool.enqueueActionBatch(ctx, internal.imports.importFeed, feedIds.map(feedId => ({ feedId })), { retry: true })
    return null
  },
})
```

| Option | Default | What it does |
|---|---|---|
| `maxParallelism` | `10` | How many jobs run at once. |
| `defaultRetryBehavior` | `{ maxAttempts: 5, initialBackoffMs: 250, base: 2 }` | How an action that asks for retries is retried: five attempts in all, 250 ms before the second, then twice as long each time. |
| `retryActionsByDefault` | `false` | Tries every failed action again, without `retry: true` on each call. |

::warning
Ask for `retry` only when it is safe to run the action twice. An action that charges a card or sends an email could do it twice.
::

- `enqueueAction` and `enqueueMutation` add one job, and their `Batch` forms add many. Each job has an id for `pool.status(ctx, id)` and `pool.cancel(ctx, id)`.
- Throw `NonRetryableError`, from the same package, when trying again can't help.
- To hear when a job ends, pass `onComplete` with a mutation made by `pool.defineOnComplete`. Write the outcome to a table of yours, and a page can follow it with `useQuery`:

```ts [backend/imports.ts]
import type { MutationCtx } from './_generated/server'

export const feedImported = pool.defineOnComplete({
  context: v.object({ feedId: v.id('feeds') }),
  handler: async (ctx: MutationCtx, { context, result }) => {
    await ctx.db.patch('feeds', context.feedId, { status: result.kind }) // 'success', 'failed' or 'canceled'
  },
})
// pool.enqueueAction(ctx, …, args, { onComplete: internal.imports.feedImported, context: { feedId } })
```

## Cache an action

A city's forecast doesn't change with every page view. Convex's [action cache](https://www.convex.dev/components/action-cache) keeps what an action returned, and gives the same answer to the next call with the same arguments. Install `@convex-dev/action-cache`, and [mount it](/docs/build/data/convex#add-a-component):

```ts [backend/weather.ts]
import { ActionCache } from '@convex-dev/action-cache'
import { DAY } from 'nuxt-backend/server'
import { v } from 'convex/values'
import { components, internal } from './_generated/api'
import { internalAction } from './_generated/server'
import { user } from './backend'

const vForecast = v.object({ high: v.number(), low: v.number() })
type Forecast = typeof vForecast.type

export const fetchForecast = internalAction({
  args: { city: v.string() },
  returns: vForecast,
  handler: async (_ctx, { city }): Promise<Forecast> => {
    const response = await fetch(`https://weather.example.com/forecast?city=${encodeURIComponent(city)}`)
    return await response.json() as Forecast
  },
})

const forecasts = new ActionCache(components.actionCache, {
  action: internal.weather.fetchForecast,
  name: 'forecast:v1',
  ttl: DAY,
})

export const forecast = user.action({
  args: { city: v.string() },
  returns: vForecast,
  handler: (ctx, { city }): Promise<Forecast> => forecasts.fetch(ctx, { city }),
})
```

::warning
Everyone who sends the same arguments gets the same answer. If the answer belongs to one person, their id must be one of the arguments, or they will see each other's data.
::

- Without `ttl`, an answer stays until you remove it. Change `name` when the action starts to return something else.
- `fetch(ctx, args, { force: true })` gets a new answer. `remove(ctx, args)` forgets one, and `removeAllForName(ctx)` forgets them all.
- A failed action isn't cached. Two calls at the same moment can both run the action.
- Expired answers are deleted once a day. When you delete a person's data, remove the answers about them too.

## What runs by itself

The package cleans up after itself, on every deployment. You schedule nothing. A cleanup starts every hour and deletes, in small batches, what is past its time in the package's own tables:

- expired sessions and codes
- old email and AI records
- unanswered invitations
- old activity
- finished exports
- [uploads nobody kept](/docs/build/data/files#what-is-cleaned-up-for-you)

It never touches your tables. [Limits and retention](/docs/reference/backend/limits#windows-and-lifetimes) says how long each kind of record is kept.

To see the last cleanup, open the [Overview tab](/docs/start/dev-loop#the-overview-tab) of DevTools, or run:

```bash
npx convex run --component backend maintenance:status
```

A part that fails is logged as `maintenance.task_failed`, and tried again in the next cleanup.

## Verify

In the Convex dashboard, **Schedules** lists what waits and what each cron did last, and **Logs** shows every run. In tests, scheduled functions run when you advance the clock ([Test backend functions](/docs/test/functions)).

## Related

- [Run a durable workflow](/docs/build/data/jobs/workflows): several steps, over minutes or days.
- [Send webhooks](/docs/build/data/jobs/webhooks): tell a customer's own systems what happened.
- [Delete old data on a schedule](/docs/build/data/retention): rows that are too old.
- [Generation jobs](/docs/build/ai/jobs): AI work in line, paid with credits.
- [Monitor errors and uptime](/docs/operate/monitoring): hear when a job fails.
