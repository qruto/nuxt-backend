import { WorkflowManager } from '@convex-dev/workflow'
import { makeFunctionReference } from 'convex/server'
import type { ObjectType, PropertyValidators } from 'convex/values'
import { readEnv } from '../core/delivery.js'
import { SEND_SEQUENCE_EMAIL_FUNCTION } from '../core/function-names.js'
import { createEmailRenderer, type EmailMessage, type EmailRenderContext } from '../email/templates.js'
import type { Email } from '../email/index.js'

/**
 * Re-exported so consumers can type a `status` query's `workflowId` arg and
 * cast a stored id back to a {@link WorkflowId} (it is a branded string).
 */
export type { WorkflowId, WorkflowStatus } from '@convex-dev/workflow'

/** The component reference accepted by WorkflowManager (`components.workflow`). */
type WorkflowComponent = ConstructorParameters<typeof WorkflowManager>[0]

/**
 * The component handle the workflow manager reads from your generated `components`
 * object (the key is picked structurally — pass the whole object).
 */
export interface WorkflowComponents {
  workflow: WorkflowComponent
}
/** The workpool options bag (`maxParallelism`, `defaultRetryBehavior`, ...). */
type WorkpoolOptions = NonNullable<ConstructorParameters<typeof WorkflowManager>[1]>['workpoolOptions']

/**
 * Sensible defaults: bounded parallelism and exponential-backoff retries so
 * transient failures recover without hammering downstream services.
 */
const DEFAULT_WORKPOOL_OPTIONS = {
  maxParallelism: 10,
  defaultRetryBehavior: { maxAttempts: 3, initialBackoffMs: 250, base: 2 },
} satisfies WorkpoolOptions

/**
 * Configure the {@link https://www.convex.dev/components/workflow | Workflow}
 * component for durable, long-running, multi-step functions. Your overrides are
 * merged onto the package defaults (`DEFAULT_WORKPOOL_OPTIONS`: bounded
 * parallelism, exponential-backoff retries).
 *
 * @example
 * ```ts [backend/exports.ts]
 * import { components } from './_generated/api'
 * import { backend } from './backend'
 *
 * export const exportReady = backend.workflows.define({
 *   args: { email: v.string(), url: v.string() },
 *   handler: async (step, { email, url }) => {
 *     // Email is sent through the `backend` component's email module.
 *     await step.runMutation(components.backend.email.send, {
 *       to: email,
 *       subject: 'Your export is ready',
 *       text: `Download it here: ${url}`,
 *     })
 *   },
 * })
 * ```
 */
export function setupWorkflows(
  components: WorkflowComponents,
  options?: { workpoolOptions?: WorkpoolOptions },
): WorkflowManager {
  return new WorkflowManager(components.workflow, {
    workpoolOptions: { ...DEFAULT_WORKPOOL_OPTIONS, ...options?.workpoolOptions },
  })
}

/** One email in an `defineEmailSequence` drip. */
export interface EmailSequenceStep<Data> {
  /** Delay before this step, in milliseconds from the previous one. */
  after: number
  /**
   * Build the email for this step — or return `null` to skip it (e.g. the
   * user already activated and the nudge is moot). `context` holds the
   * recipient's language (`locale`, and `t` over the `messages` of the
   * sequence's `email`) and the `brand`. The `html` (a fragment: build it
   * with `html` from `nuxt-backend/email`, which escapes what it
   * interpolates) goes into the layout every packaged email uses, and the
   * `text` gets the footer's words; an `html` that is a whole document
   * (`<html …>`) is sent as it is.
   *
   * A `topic` (one `defineBackend({ email: { topics } })` declares) marks
   * the email as marketing, as in `email.send`: it goes only to someone in
   * the topic, under the sending rules, with its unsubscribe link, and is
   * left out for anyone else, whose sequence goes on. Without one it is
   * transactional and always goes.
   */
  email: (data: Data, context: EmailRenderContext) => (EmailMessage & { topic?: string }) | null
}

/**
 * The `backend` component's parts a sequence uses, structurally: the email
 * transport, and the auth adapter a sequence with a `userId` reads the
 * account through.
 */
interface SequenceEmailComponents {
  backend: {
    email: {
      send: unknown
    }
    adapter?: {
      findOne?: unknown
    }
  }
}

/** The account a step is sent for, as the auth tables hold it now. */
interface SequenceRecipient {
  email: string
  name: string
  locale?: string | null
}

/** The journal's name for a step that sends: the one the workflow component gives a direct call of the component's `email.send`. */
const SEND_STEP = 'backend/email/send'

/**
 * What a step renders with: the data as started, or for a sequence that
 * carries a `userId`, the account's current `email` and `name` over it,
 * and the language it reads in: the account's, else the data's own
 * `locale`. `null` once the account is gone (deleted since the sequence
 * started), so nobody is written to.
 */
async function currentRecipient<Data extends Record<string, unknown>>(
  step: { runQuery: (query: never, args: never) => Promise<unknown> },
  findUser: unknown,
  data: Data,
): Promise<{ data: Data, locale: string | null } | null> {
  const started = typeof data.locale === 'string' ? data.locale : null
  const userId = data.userId
  if (typeof userId !== 'string' || !findUser) return { data, locale: started }
  const user = await step.runQuery(findUser as never, {
    model: 'user',
    where: [{ field: '_id', value: userId }],
  } as never) as SequenceRecipient | null
  if (!user) return null
  return {
    data: {
      ...data,
      ...('email' in data ? { email: user.email } : {}),
      ...('name' in data ? { name: user.name } : {}),
    },
    locale: user.locale ?? started,
  }
}

/**
 * A durable, multi-step email sequence (onboarding drips, cancellation
 * follow-ups): each step sleeps its `after` delay durably (survives restarts
 * and deploys via the workflow component), then sends through the backend
 * component's email module — delivery-tracked like every other transactional
 * email — or, for an email with a `topic`, through the app's `email.send`.
 * Cancel a started sequence with the workflow manager's own
 * `workflow.cancel(ctx, id)`.
 *
 * A sequence started with a `userId` follows the account: before each email
 * it reads the user, ends the sequence when the account is gone (deleted
 * since sign-up), and hands the step the account's current `email` and
 * `name` in place of the ones captured when it started.
 *
 * Every step's email goes into the layout the package's own emails use, in
 * the recipient's language: the account's (`user.locale`), else a
 * `locale` the sequence was started with. Pass the app's `email` (from
 * `backend/backend.ts`) for its brand and its `messages`; without it, the
 * brand comes from `EMAIL_FROM` and `SITE_URL`, and `t` reads English.
 *
 * A run replays its steps each time it wakes. A step's email may render
 * differently on a replay (an edited subject, a new translation, another
 * `EMAIL_FROM`, a new layout): the email it sent stays sent, and the run goes
 * on. Adding, dropping or moving a step, or a sleep, fails a run that has
 * passed it.
 *
 * @example
 * ```ts [backend/backend.ts]
 * import { html } from 'nuxt-backend/email'
 *
 * export const onboardingSequence = backend.email.defineSequence({
 *   args: { userId: v.string(), email: v.string(), name: v.string() },
 *   steps: [
 *     { after: 24 * 60 * 60 * 1000, email: ({ email, name }, { t }) => ({ to: email, subject: t('onboarding.day1', { name }), html: html`<p>${t('onboarding.day1Body')}</p>` }) },
 *     { after: 3 * 24 * 60 * 60 * 1000, email: ({ email }) => ({ to: email, subject: 'Getting the most out of it', text: '…' }) },
 *   ],
 * })
 * // started from the user:created hook:
 * //   await backend.workflows.start(ctx, internal.backend.onboardingSequence, { userId, email, name })
 * ```
 */
export function defineEmailSequence<Args extends PropertyValidators>(
  workflow: WorkflowManager,
  components: SequenceEmailComponents,
  options: {
    args: Args
    steps: EmailSequenceStep<ObjectType<Args>>[]
    /** The app's email domain: its brand and `messages` reach every step. */
    email?: Pick<Email, 'compose'>
  },
) {
  const send = components.backend.email.send
  const findUser = components.backend.adapter?.findOne
  const fallback = createEmailRenderer({}, () => ({ siteUrl: readEnv('SITE_URL'), from: readEnv('EMAIL_FROM') }))
  const composer: Pick<Email, 'compose'> = options.email ?? { compose: (build, composeOptions) => fallback.compose(build, composeOptions?.locale) }
  return workflow.define({
    args: options.args,
    handler: async (step, data) => {
      for (const [index, sequenceStep] of options.steps.entries()) {
        if (sequenceStep.after > 0) {
          await step.sleep(sequenceStep.after, { name: `email-sequence-wait-${index}` })
        }
        const current = await currentRecipient(step, findUser, data)
        if (!current) return
        const message = await composer.compose(context => sequenceStep.email(current.data, context), { locale: current.locale })
        if (!message) continue
        // The rendering is derived output: the layout, the brand (EMAIL_FROM,
        // SITE_URL) and the messages are read again on every replay, and any
        // of them may have changed since the step ran. A replayed send never
        // runs again, so the journal checks its name and kind, not its args:
        // a new translation, a copy edit or a package release leaves a
        // running sequence alone.
        // Both ways to send go by one name in it, so a step may gain or lose
        // its `topic` while people are in the sequence.
        const { topic, ...content } = message
        if (topic === undefined) await step.runMutation(send as never, content as never, { unstableArgs: true })
        else await step.runMutation(makeFunctionReference<'mutation'>(SEND_SEQUENCE_EMAIL_FUNCTION) as never, { ...content, topic } as never, { name: SEND_STEP, unstableArgs: true })
      }
    },
  })
}
