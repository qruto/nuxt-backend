---
name: nuxt-backend-ai
description: AI features in a Nuxt app on nuxt-backend, paid for in credits. Metered actions and streams (backend.ai.meteredAction, backend.ai.stream, ctx.model, useAiStream), pricing tokens, budgets and spending limits, the job queue for long generations (backend.ai.defineQueue, useJob), chat and knowledge search, checking prompts and images, moderation providers and reports, and labelling AI-generated images. Use when adding or pricing an AI feature, streaming a response, generating images in the background, building a chat, moderating content, or capping AI spend. Read the nuxt-backend core skill first.
---

# nuxt-backend: AI

AI features the app sells for prepaid credits. `nuxt-backend/ai` is experimental. The
`nuxt-backend` core skill holds the rules every change follows.

Everything hangs off `backend.ai`, from `defineBackend({ ai: { … } })` in `backend/backend.ts`. The `ai`
key needs `billing: { catalog, products }` beside it. An app has no `backend/ai.ts`.
Install `ai` (the AI SDK) first, and `@convex-dev/ai-sdk-provider` for Convex's gateway.

## Metered actions

- `export const write = backend.ai.meteredAction({ meter: 'credits', cost: 2, model, args, returns, handler })`
  in a file of the feature. `args`, `returns` and `handler` are required. `ctx.usage` says who pays.
- It checks the person, the rate limit (`ai`), `moderate`, the budget, then takes the credits, runs, and
  charges. A handler that throws gives them back, except with `charge: 'start'`.
- `cost: { estimate, creditsPerUsd }` reserves the estimate and charges what the calls cost. Add `prices`
  for a model that reports no cost.
- Refuse bad input before it costs anything: throw `backendError('invalid_input', { field })` in a `cost` function.
- Show refusals with `getBackendError(error)`: `insufficient_credits` (`data.need`), `rate_limited`
  (`data.retryAfter`), `unavailable`, `invalid_input` with `content_blocked`.

## Models and limits

- Name a model `provider/model` and call it with the AI SDK: `generateText({ model: ctx.model(), prompt })`.
- `ai: { gateway }` picks the route: Convex's gateway (a paid Convex plan, no key), Vercel's
  (`AI_GATEWAY_API_KEY` in `.env.local`, then `npx nuxt-backend env push`), or an order of both.
- `ai: { budget: { units, period } }` caps each workspace, `spendLimit` the whole app's day, and the
  `pause_ai` switch stops all AI. Set a limit at the gateway too: ours reads costs after the fact.
- With no gateway, calls are refused `not_configured`, in development too. In tests, a stand-in answers.

## Streaming

- `export const { start, body } = backend.ai.stream({ name, meter, cost, args, handler })`, with
  `handler: async (ctx, args, { append })`. `useAiStream({ start, body })` shows it, also after a reload.
- Import the stream's file in `backend/http.ts` when that file is your own.
- The text is kept 30 days. To keep an answer, write it to your table at the end of the handler, under
  `ctx.usage.userId` or `ctx.usage.entityId` (who pays: the workspace, or the account).
- A stream that fails gives the credits back and ends in `status` `error` or `timeout`: show it. One the
  person stops, or leaves, still finishes on the server and is charged.
- `body` is public: anyone with a stream's id can read it.

## Jobs

- For more than a few seconds of work: `backend/jobs.ts` with `export const jobs = backend.ai.defineQueue({
  concurrency })` and `export const { getJob, cancelJob, getQueue, listJobs, setQueue, retryJob, discardJob,
  runQueue, billJob } = jobs`. Keep the file name and the names.
- `jobs.define({ meter, cost, args, handler })` orders steps with `job.run(internal.x.step, args)`;
  `jobs.step({ model, args, handler })` makes one model call each. The job's code runs again after a
  restart, so read data and call models in steps only. A step may run twice: replace, don't add.
- Video and speech: in a step, `ctx.video()` for `experimental_generateVideo`, `ctx.speech()` for
  `generateSpeech` (always name a `voice`), `ctx.transcription()` for `transcribe`, each with
  `...ctx.callSettings`. Keep the file with `ctx.storeMedia(file, { inputs })`. A video takes minutes: set the
  step's `timeout`, below the queue's `stallAfter`, and make one video in each step.
- Start with `jobs.enqueue(ctx, internal.x.job, args)` in the mutation that writes the row. Follow it
  with `useJob(id)`. A failed job gives its credits back. With `charge: 'output'`, call
  `job.progress({ done, total })` after each thing made: a canceled job pays that share, or its whole `cost`.
- `jobs.get` and `jobs.cancel` don't check who asks. Your function must.

## Chat and knowledge search

- Both need a component: install `@convex-dev/agent` or `@convex-dev/rag`, delete the `managed` line of
  `backend/convex.config.ts`, and `app.use()` it.
- `export const { threads, messages, send, remove, reply } = backend.ai.chat({ name, model, instructions,
  meter, cost })`, then `useChat(api.chat)`. `knowledge` grounds it, `billTo: 'app'` puts it on your bill.

## Safety

- `moderate` checks what people write, before the model runs. **Nothing checks what a model answers or
  draws.** Call `backend.ai.requireSafe(ctx, { images: [id] }, { stage: 'output' })` in the step that made it.
- A check that can't be made refuses the content. Never catch that and go on.
- With `inferenceRegion: 'eu'` the default classifier reads text only: image checks are refused until you
  name an image provider.
- Never call a check proof that content is legal or safe. It misses some. Keep the report button, and follow
  https://nuxt-backend.dev/docs/ship/compliance/moderation. For suspected child abuse material, follow
  https://nuxt-backend.dev/docs/ship/compliance/moderation#known-abuse-material and don't write to the uploader.
- Keep secrets out of prompts, show answers as text, and give a model no tool that writes.
- Reports: `admin: { reports: { describe, hide, restore } }`, then `api.backend.reportContent`.
- Generated images: `ai: { provenance: { name } }`, `ctx.storeImage(file, { inputs })`, and `<AiLabel>` beside
  each one. The EU AI Act asks for both. `ctx.storeMedia` signs MP4, MOV, M4A, MP3 and WAV up to 12 MB the same way.

## Tasks

<!-- generated:tasks -->
- [AI gateway](https://nuxt-backend.dev/docs/build/ai/models/gateway): Reach every AI model through Convex, with no key, or through Vercel, with one. Which to choose, how to set it up, and how to limit the bill.
- [Choose a model](https://nuxt-backend.dev/docs/build/ai/models): Call a model from any provider by its name, charge for what each call cost, and set limits: per workspace, per day, and for the whole app. Reach for `nuxt-backend/ai`.
- [Meter an AI action](https://nuxt-backend.dev/docs/build/ai/metered-actions): Make one AI call that people pay for in credits. It is refused before it costs anything, and free when it fails. Reach for `nuxt-backend/ai`.
- [Stream a response](https://nuxt-backend.dev/docs/build/ai/streaming): Show an answer word by word as the model writes it. It survives a reload, and costs nothing if it fails. Reach for `useAiStream()`.
- [Give plans priority in the queue](https://nuxt-backend.dev/docs/build/ai/jobs/priority): Let paid plans start sooner, run more jobs at once and spend more in a day, while free jobs still get their turn. And let a visitor try one job before they sign up.
- [Charge for a queued job](https://nuxt-backend.dev/docs/build/ai/jobs/credits): Set a job's price. The credits are reserved while it waits, charged when it starts, and given back when it fails. Or charge only for what it made.
- [Operate the queue](https://nuxt-backend.dev/docs/build/ai/jobs/operate): Pause the queue, run more jobs at once, change what a plan gets, keep models under their rate limits, and run failed jobs again, all without a deploy.
- [Make video and speech](https://nuxt-backend.dev/docs/build/ai/jobs/media): Turn a prompt into a video, a text into a voice, and a recording into text, in a job people pay for in credits.
- [Run generation jobs](https://nuxt-backend.dev/docs/build/ai/jobs): Put long AI work in a queue. Each person sees their place in line and the progress, a job that fails gives the credits back, and a deploy doesn't interrupt it.
- [Add knowledge search](https://nuxt-backend.dev/docs/build/ai/chat/knowledge-search): Let people search their workspace's documents by meaning, and let a chat answer from them. Each workspace only ever finds its own. Reach for `nuxt-backend/ai`.
- [Add chat](https://nuxt-backend.dev/docs/build/ai/chat): Give each person a conversation with an AI model. Replies appear as they are written, are paid for in credits, and are still there after a reload. Reach for `nuxt-backend/ai`.
- [Choose moderation providers](https://nuxt-backend.dev/docs/build/ai/content-safety/providers): Check images with Azure, ask OpenAI about close calls, and connect a list of known child abuse material. And give people the reasons for each decision.
- [Keep content safe](https://nuxt-backend.dev/docs/build/ai/content-safety): Check prompts and uploads before you spend money on them, let people report what slips through, and decide about reports in the admin console.
- [Label AI-generated content](https://nuxt-backend.dev/docs/build/ai/provenance): Say what a model made: in the file, where software can read it, and on the page, where people can. For images, video and sound, with signed content credentials.
<!-- /generated:tasks -->

## The API

[references/api.md](references/api.md) lists the composables, components, server utilities,
import paths, doctor findings and env of this area, each with its doc comment's first sentence.
