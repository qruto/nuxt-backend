import { defineComponent } from 'convex/server'
import { v } from 'convex/values'
import aggregate from '@convex-dev/aggregate/convex.config'
import rateLimiter from '@convex-dev/rate-limiter/convex.config'
import resend from '@convex-dev/resend/convex.config'
import workflow from '@convex-dev/workflow/convex.config'
import workpool from '@convex-dev/workpool/convex.config'

/**
 * The all-in-one `backend` Convex component: auth tables + adapter, transactional
 * email (with the Resend component nested inside), the billing entitlement cache,
 * and gift purchases — one mount, one dashboard entry.
 *
 * Auth — we intentionally do NOT mount `@convex-dev/better-auth/convex.config`.
 * The upstream component would surface as a separate `backend/betterAuth` entry
 * in the Convex dashboard and would never receive writes — our own `schema.ts` +
 * `adapter.ts` own all auth tables (the "hybrid component" pattern documented at
 * https://docs.convex.dev/components/authoring). The `@convex-dev/better-auth`
 * runtime is consumed as plain code only (via `createApi` etc.).
 *
 * Email — the Resend component is nested as a child so transactional email
 * (auth OTP, verification, welcome, invitations, gift notifications) ships out
 * of the box; the consumer only mounts `backend` and sets `EMAIL_API_KEY`. The
 * Resend client runs in `backend`'s own functions (see `email.ts`), so it stays
 * encapsulated behind this component's API.
 *
 * Waitlist — the order people wait in is an aggregate (`waitlistRank`, queued
 * writes), and the mirror of launch-news contacts to the email provider runs
 * on a workpool (`waitlistMirror`) with retries and backoff, both nested here
 * so a waitlist needs nothing mounted beside `backend`. The lifecycle
 * emails' events go to the provider through the same workpool, so the two
 * share one limit (`providerPool.ts`).
 *
 * Growth funnel — the counts of each step, dimension and week, of each
 * cohort's active weeks, are an aggregate
 * (`funnelCounts`) nested here, so the funnel needs nothing mounted beside
 * `backend` and nothing leaves the deployment.
 *
 * Outgoing webhooks — the requests to the customers' own servers run on a
 * workpool of their own (`outgoingPool`), so a slow server holds up no
 * other work of the package's.
 *
 * Limits, workflows and the free plan's queue — the app's code runs on these,
 * and an app calls only the functions of what it mounts itself. So
 * `rateLimiter/` and `workflow/` hold one forwarding function for each of the
 * child's (see `forward.ts`), and the package hands `components.backend.rateLimiter`
 * and `components.backend.workflow` to the children's own clients. An app
 * that wants a queue or limits of its own mounts another.
 *
 * Components are isolated from the app's environment variables, so `backend`
 * declares the email config it needs here; the mounting app forwards the
 * deployment's values by reference via `app.use(backend, { env: {...} })`
 * (the scaffolded `convex.config.ts` does this). The component reads them
 * type-safely through
 * the generated `env` export (see `email.ts`). All optional — a deploy
 * succeeds without them and email degrades in a designed way (sends no-op,
 * codes and invitations to real addresses refused, webhooks rejected) until
 * `EMAIL_API_KEY` is set. `MONITORING_DSN` is where the component's cron checks
 * in (see `monitoring.ts`), from a deployment whose `BACKEND_ENVIRONMENT`
 * says it is neither a dev nor a preview one; unset, it checks in nowhere.
 * `BACKEND_ENVIRONMENT` also decides the email test mode. `STORAGE_*` names
 * the bucket large files go to (see `bucket.ts`); without it they stay in
 * the component's storage.
 */
const component = defineComponent('backend', {
  env: {
    BACKEND_ENVIRONMENT: v.optional(v.union(v.literal('development'), v.literal('preview'), v.literal('sandbox'), v.literal('production'))),
    EMAIL_API_KEY: v.optional(v.string()),
    EMAIL_FROM: v.optional(v.string()),
    EMAIL_WEBHOOK_SECRET: v.optional(v.string()),
    MONITORING_DSN: v.optional(v.string()),
    STORAGE_ACCESS_KEY_ID: v.optional(v.string()),
    STORAGE_BUCKET: v.optional(v.string()),
    STORAGE_ENDPOINT: v.optional(v.string()),
    STORAGE_SECRET_ACCESS_KEY: v.optional(v.string()),
  },
})

component.use(resend)
component.use(aggregate, { name: 'waitlistRank' })
component.use(workpool, { name: 'waitlistMirror' })
component.use(aggregate, { name: 'funnelCounts' })
component.use(rateLimiter)
component.use(workflow)
component.use(workpool, { name: 'planStarts' })
component.use(workpool, { name: 'outgoingPool' })

export default component
