---
name: nuxt-backend-data
description: Data in a Nuxt app on nuxt-backend. Your own Convex tables and functions, live queries, mutations, actions and pagination from Vue, server rendering, error codes and how to read and throw them, search, counts and sums, who is online, checked file uploads, images, private URLs and share links, API keys and endpoints for other programs, retention rules, workflows, queued work, cached action results, scheduled jobs, migrations, and webhooks sent to customers' systems. Use when adding a Convex table or function, reading or writing app data, handling a refused call, searching or counting, uploading, showing or sharing files, giving customers an API or API keys, deleting old rows, mounting a Convex component, running background, bulk and scheduled work, or telling another system what happened. Read the nuxt-backend core skill first.
---

# nuxt-backend: data, files and jobs

The app's own tables live in `backend/schema.ts` (a new app has none: create it), and its functions
in other files of `backend/`. The package's tables are sealed inside the `backend` component: reach
them through functions and composables, never `ctx.db`. The `nuxt-backend` core skill holds the
rules every change follows.

## Tables and functions

- Build every function with `user`, `member` or `admin` from `backend/backend.ts`, with `returns`
  (the `nuxt-backend-auth` skill). Data belongs to a workspace unless it is plainly one person's.
- A workspace's table stores `workspaceId: v.string()` and `authorId: v.string()`, from
  `ctx.workspace.id` and `ctx.user.id`, never from the arguments. List through
  `.index('by_workspace', ['workspaceId'])`. A function that takes a row's id compares
  `row?.workspaceId !== ctx.workspace.id` and throws
  `backendError('forbidden', { reason: 'other_workspace' })`, the same for a missing row.
- Read with `withIndex` and a bound (`take`, `paginate`), not `.filter()` or a bare `collect()`.
- A table that names a person joins export and erasure:
  `defineBackend({ account: { sources: { strips: { description, export, forget } } } })`, where
  `export` is an internal query of `{ userId }` and `forget` an internal mutation of
  `{ userId?, email? }` that answers `{ done }` and runs again until it is `true`:
  https://nuxt-backend.dev/docs/build/auth/accounts/data.
- A new required field takes three steps: optional, a migration, then required.

## Reading and writing

- `useQuery`, `useMutation`, `useAction` and `usePaginatedQuery` take refs from `#backend/api`.
  They are auto-imported under these names; the base module's brand-named ones are not.
- Skip a `user`, `member` or `admin` query until `useAuth().isAuthenticated`:
  `useQuery(api.strips.list, () => (isAuthenticated.value ? {} : 'skip'))`. `isSignedIn` is `true` a
  moment before the connection holds the session, and a read asked then is refused
  `unauthenticated`. The package's own composables wait by themselves.
- `useQuery` is `undefined` while it loads and throws on a failure. `useQuery_experimental({ query,
  args })` keeps the error in its result.
- `await useAsyncQuery(query, args)` renders the data on the server, signed-in reads included, and
  goes live in the browser: `data`, `error`, `status`, `refresh`. On a server-rendered page, add no
  `isAuthenticated` guard: it is `false` on the server and turns the read off. With `ssr: false`,
  pass `'skip'` until it is `true`.
- Never put `swr`, `isr`, `cache` or `prerender` on a page that reads signed-in data: the stored
  render is the refusal.
- In `server/`, `backendAuth(event).fetchAuthQuery`, `fetchAuthMutation` and `fetchAuthAction` run a
  function as the signed-in person.
- `<ConnectionStatus>` says a drop in words, and the packaged pages include it. Do not build a
  retry button: the client reconnects and sends waiting mutations.
- `useSearch(query, term, { debounce?, args? })`, `useRoomPresence(roomId)`,
  `useShareLink(table, id)` and `useWorkflowStatus(query, workflowId)` take a value, ref or getter
  and return a plain object to destructure, with `error` as `{ code, data, message } | null`. A read
  never throws; an action rejects and fills `error` too.
  Rules: https://nuxt-backend.dev/docs/reference/nuxt/conventions.

## Errors

A refusal is a `ConvexError` with a stable code (`unauthenticated`, `reauthentication_required`,
`forbidden`, `no_workspace`, `rate_limited`, `insufficient_credits`, `feature_required`,
`quota_exceeded`, `invalid_input`, `not_ready`, `unavailable`). Production hides a plain `Error` as
"Server Error".

- Read one with the auto-imported `getBackendError(error)`: branch on `code`, show `message`. It is
  `null` for a crash.
- `useRateLimit('sendMessage')` says before the call whether it would be `rate_limited`, and for how many
  seconds. The refusal still needs handling.
- Refuse with `throw backendError(code, data)` from `nuxt-backend/server`. `data.message` is for the
  person; a third argument is for the log.
- Codes: https://nuxt-backend.dev/docs/reference/backend/errors.

## Files

`backend.storage` is ready in a new app: PNG, JPEG and WebP up to 10 MB, with location data removed.
The `storage` key of `defineBackend` changes that: `maxSize`, `accept`, `stripMetadata`,
`quota: { files, bytes }`. Store a file's id as `v.string()`.

- Small photo (up to 16 MiB a call): pass the bytes to your mutation as `v.bytes()`, then
  `backend.storage.store(ctx, bytes, { userId, workspaceId })`. File and row commit together.
- Larger, or with progress: `<UploadField :claim>`, `useUpload()` or `useUploadQueue({ after })`, then
  `backend.storage.claim(ctx, fileId, { userId, workspaceId })` in your mutation. The type check runs
  just after, and the URL is `null` until then. An upload nobody claims goes after a day.
- Phone photos: `:prepare="preparePhoto"` on the field. HEIC outside Safari needs `heic-to`.
- Content check before keeping: `backend.storage.acceptUpload(ctx, id, { check, safety: backend.ai, about, keep })`
  in an action.
- When a row lets go of a file, call `backend.storage.release(ctx, id)` in the same mutation;
  `expire(ctx, id, at)` deletes it later. Neither checks the caller: pass an id from a row you
  checked, never from the arguments. `discard` deletes only unclaimed uploads.
- Show one with `<StorageImage :get-url="api.backend.getFileUrl" :storage-id>`, or return
  `backend.storage.fileUrl(ctx, id)` from a query that checked the reader, for
  `<NuxtImg provider="backend">`. Such a URL works for whoever has it; `signedUrl(ctx, id, { ttl })` ends.
- Share a row: `backend.storage.shareable(table, { path, canShare, ogImage, onEnable })` below
  `defineBackend`, `useShareLink` on the page, `resolveShareLink(ctx, table, token)` in a public query.
  Serve its images with `signedUrl`, and never store or log the link.

## An API for other programs

- Turn it on in `defineBackend`: `permissions: { 'strips:read': 'Read comic strips' }` and
  `apiKeys: {}`. Take `key` from `backend.functions` beside `member`.
- The endpoints live in `backend/v1.ts`, served at `/api/v1` on the app's own address:
  `export const { read, write, describe } = backend.defineApi({ 'GET /strips/{id}': key.query({
  permission, summary, args, returns, handler }) })`. Export all three. `GET` takes `key.query`,
  every other method `key.mutation`. Never write your own key table or `httpAction` for this.
- In a handler, `ctx.workspace.id` is the key's workspace and `ctx.caller` the key. There is no
  `ctx.user`. Compare `row?.workspaceId` with it and throw `backendError('not_found')`.
- `returns` is checked, and an undeclared field answers a 500: return named fields, not rows.
- `tool: true` offers the endpoint to people's AI assistants too, with the `agents` key
  (`{ destructive: false }` when it only adds). The model reads `summary`, `description` and `fields`.
- `billing.spendCredits` and a job's `enqueue` charge the key's workspace. Long work answers a job id.
- `Idempotency-Key`, limits per key, problem documents (RFC 9457) and `/api/v1/openapi.json` are
  built in. Owners and admins manage keys on `/settings` (`<ApiKeySettings>`, `useApiKeys`).
- Once customers call it, only add to a version. A breaking change is a new file, `backend/v2.ts`.

## Webhooks to a customer's system

- Name the events in `defineBackend`: `webhooks: { events: { 'strip.finished': { label: 'A comic strip is
  ready', data: v.object({ id: v.string() }) } } }`. Then call `backend.webhooks.send(ctx, { workspaceId,
  type, data })` in the mutation where it happens.
- Don't `fetch` an address a person typed: `send` signs, retries for three days, logs and refuses
  private networks. An address starts with `https://` and is public, so `localhost` can't be one.
- Whoever holds `webhooks:manage` (owners and admins) adds addresses on `/settings`, sees what was sent
  and sends it again. The section is `<WebhookSettings>`; for a page of your own, use `useWebhooks` and
  `useWebhookDeliveries`. The signing secret is answered once.
- `backend.webhooks` in your own functions checks nobody: put `permission: 'webhooks:manage'` on the
  `member` builder and pass `ctx.workspace.id`.

## Search, counts and background work

Several of these are Convex components the app mounts itself: install it, delete the first line
(`// nuxt-backend: managed`) of `backend/convex.config.ts`, then add one direct import and one
`app.use` (https://nuxt-backend.dev/docs/build/data/convex#add-a-component).

- Search: a `.searchIndex` on the table and `search(ctx, table)` from `nuxt-backend/data`, with
  `.eq('workspaceId', …)`. `backend.search.define` searches a whole
  table, every row of it: public data only.
- Counts and sums: `@convex-dev/aggregate` with `convex-helpers` triggers, through the `builders` key
  of `defineBackend`. Every other write to the table needs the same wrapped mutation.
- A number many people change at once: `@convex-dev/sharded-counter`.
- Who is here: the `presence: { canJoin }` key of `defineBackend`, on `@convex-dev/presence`.
  Without `canJoin` anyone signed in enters any room but `workspace:<id>`, which takes members only. In
  `canJoin`, read membership from the `member` table: claims outlive a removal.
- Old rows: `backend.retention.define({ fn, table, index, match, ttl, schedule, onDelete })` and
  `backend.retention.schedule(crons, rules)` in `backend/crons.ts`. The index
  ends with the time, a `v.number()` field. A row without the field is deleted on the first run, a row
  with `null` there never.
- Once and later: `ctx.scheduler.runAfter`. On a clock: `cronJobs()` in `backend/crons.ts`. A schedule
  per person: `@convex-dev/crons`. Every run is a billed function call: don't poll.
- Steps that must all happen: `backend.workflows.define` and `.start`, each effect in a step. Actions
  are retried only with `{ retry: true }`: ask only when running one twice is safe.
- A finished run keeps its arguments and what each step returned: return only the fields you need, and
  call `backend.workflows.cleanup(ctx, id)` once nobody reads it, and in your `forget` function.
- Many jobs a few at a time: `@convex-dev/workpool`, mounted with a `name`.
- The same expensive call again: `@convex-dev/action-cache`. The arguments are the whole key: put the
  person's id among them when the result is theirs.
- Migrations: `@convex-dev/migrations`. Dry-run first.
- The package cleans its own tables. Don't write crons for them.

## Tasks

<!-- generated:tasks -->
- [Your data](https://nuxt-backend.dev/docs/build/data/your-data): Add tables of your own, with a schema and functions that only let the right people in. Covers rows that belong to a workspace, ids of accounts and workspaces, and what to do when a person leaves.
- [Render data on the server](https://nuxt-backend.dev/docs/build/data/read-write/server-rendering): Send pages with their data already in the HTML, signed-in reads included, and let them go live in the browser. Also call your backend functions from your own server routes.
- [Handle errors](https://nuxt-backend.dev/docs/build/data/read-write/errors): Find out why a call was refused with getBackendError, show the right message or the way out, and refuse calls in your own functions with the same codes. Reach for `nuxt-backend/server`.
- [Keep counts and sums](https://nuxt-backend.dev/docs/build/data/read-write/aggregates): Show how many rows there are, or what they add up to, without reading them all. Use an aggregate that your writes keep up to date, or a counter that many people can change at once.
- [Show who is here](https://nuxt-backend.dev/docs/build/data/read-write/presence): Show the other people who have the same page open: useRoomPresence lists them live with their names and pictures, and your backend decides who may enter each room. Reach for `nuxt-backend/data`.
- [Query and update data](https://nuxt-backend.dev/docs/build/data/read-write): Read live data in Vue with useQuery, write with useMutation, and show a change before the server answers. Also call actions, load long lists a page at a time, search, and show when the connection drops. Reach for `nuxt-backend/data`.
- [Accept checked uploads](https://nuxt-backend.dev/docs/build/data/files/checked-uploads): Set which files your app keeps and how many, and take large ones through the ready-made field or a composable. Shrink phone photos in the browser, and check what a photo shows before you keep it.
- [Keep large files in a bucket](https://nuxt-backend.dev/docs/build/data/files/large-files): Send files over 8 MB, such as video, to a Cloudflare R2 or Amazon S3 bucket of your own: name the bucket, let your site use it, and keep the code you have.
- [Share by link](https://nuxt-backend.dev/docs/build/data/files/share-links): Let a person share one of their rows with anyone who has the link, and turn the link off again. Show the row on a public page with a preview image, and credit the sharer when a reader signs up.
- [Files](https://nuxt-backend.dev/docs/build/data/files): Let people upload photos and files, and keep each one with the row it belongs to. Show images in the right size, give out links that end, and know what is cleaned up for you.
- [Delete old data on a schedule](https://nuxt-backend.dev/docs/build/data/retention): Keep rows only as long as you need them: a retention rule deletes a table's old rows every night, in small batches, with the files that belong to them. This page also shows how to store a secret token safely.
- [Run a durable workflow](https://nuxt-backend.dev/docs/build/data/jobs/workflows): Run work of several steps that must all happen, with waits of minutes or days between them. A workflow remembers what is done, survives restarts and deploys, and shows its progress live on a page. Reach for `nuxt-backend/data`.
- [Migrate data](https://nuxt-backend.dev/docs/build/data/jobs/migrations): Change rows that already exist while the app keeps running: try the migration first, run it in batches, and continue where it stopped. Then make a new field required without blocking the deploy.
- [Background work](https://nuxt-backend.dev/docs/build/data/jobs): Run work after the request is over: once and later, on a schedule, or many jobs a few at a time. Also cache a slow call, and see what the package runs by itself.
- [Convex](https://nuxt-backend.dev/docs/build/data/convex): Set up Convex, the service that runs your database and functions: the account, the region, development and production, the keys, adding a component, and what it costs.
- [Write an endpoint](https://nuxt-backend.dev/docs/build/data/api/endpoints): Declare what a program can call with an API key: take input from the address and the body, change data once, charge credits, start long work, refuse a call, and add a version.
- [Describe your API](https://nuxt-backend.dev/docs/build/data/api/description): Your API writes its own description, an OpenAPI file at /api/v1/openapi.json. Show it as a documentation page, make a client library from it, or keep it private.
- [Send webhooks](https://nuxt-backend.dev/docs/build/data/api/webhooks): Tell a customer's own systems what happened in your app. Name your events and send them. Each workspace adds its addresses on its settings page, and sees what was sent. Reach for `nuxt-backend/events`.
- [Let other programs in](https://nuxt-backend.dev/docs/build/data/api): Give a workspace API keys, so its own scripts and tools can read and change its data. You list what a key may call, and the workspace's admins make the keys on the settings page.
<!-- /generated:tasks -->

## The API

[references/api.md](references/api.md) lists the composables and import paths of this area, each
with its doc comment's first sentence.
