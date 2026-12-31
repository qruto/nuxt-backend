import { createFunctionHandle, type FunctionReference, makeFunctionReference, type RegisteredMutation } from 'convex/server'
import { v } from 'convex/values'
import { type DocumentSource, documentHandles, type ThreadSource, threadHandles } from '../ai/handles.js'
import { RUN_QUEUE } from '../ai/jobs/queue.js'
import type { AuthorizationComponents } from '../core/authorization.js'
import { RECORD_WEBHOOK_OFF_FUNCTION, RUN_BILLING_EFFECTS_FUNCTION, RUN_GIFT_SWEEP_FUNCTION, RUN_HOOKS_FUNCTION, RUN_REFERRAL_SWEEP_FUNCTION } from '../core/function-names.js'
import { packagedBuilders } from '../core/packaged.js'

// What a backup put back needs from the app: function handles, which are
// good only in the deployment that made them (components/backend/restored.ts
// says what stands still without). `nuxt-backend backup restore` runs it.

/** The component handles a restore reaches: the Agent and RAG components are the app's own mounts, there or not. */
export type RestoredComponents = AuthorizationComponents & {
  backend: {
    restored: {
      renew: FunctionReference<'mutation', 'internal', {
        gifts: string
        referrals: string
        effects: string
        hooks: string
        jobs?: string
        webhooks?: string
        threads?: Awaited<ReturnType<typeof threadHandles>>
        documents?: Awaited<ReturnType<typeof documentHandles>>
      }, null>
    }
  }
}

/** The function `backend/backend.ts` deploys. */
export interface RestoredApi {
  /**
   * After a backup was put back: give the rows that call the app this
   * deployment's function handles, and have the job queue go on. For each
   * workflow named, answers the handle of its function here, or `null`
   * where there is none: a run of it that was copied goes on only under
   * the handle it holds. Safe to run again.
   */
  resumeAfterRestore: RegisteredMutation<'internal', { workflows?: string[] }, Promise<{ workflows: Array<string | null> }>>
}

const handleOf = (name: string): Promise<string> => createFunctionHandle(makeFunctionReference<'mutation'>(name))
/** What only some apps have: a component they mount, a queue, a workflow no deploy took out. */
const orNothing = <Value>(found: Promise<Value>): Promise<Value | undefined> => found.catch(() => undefined)

/**
 * The function that follows a restore.
 *
 * @internal
 */
export function setupRestored(components: RestoredComponents): { api: RestoredApi } {
  const fn = packagedBuilders({ components })
  const mounted = components as RestoredComponents & { agent: ThreadSource, rag: DocumentSource }
  const resumeAfterRestore = fn.mutation('resumeAfterRestore', {
    policy: { access: 'internal' },
    args: { workflows: v.optional(v.array(v.string())) },
    returns: v.object({ workflows: v.array(v.union(v.string(), v.null())) }),
    handler: async (ctx, { workflows = [] }) => {
      const jobs = await orNothing(createFunctionHandle(RUN_QUEUE))
      const webhooks = await orNothing(handleOf(RECORD_WEBHOOK_OFF_FUNCTION))
      const threads = await orNothing(threadHandles(mounted.agent))
      const documents = await orNothing(documentHandles(mounted.rag))
      await ctx.runMutation(components.backend.restored.renew, {
        gifts: await handleOf(RUN_GIFT_SWEEP_FUNCTION),
        referrals: await handleOf(RUN_REFERRAL_SWEEP_FUNCTION),
        effects: await handleOf(RUN_BILLING_EFFECTS_FUNCTION),
        hooks: await handleOf(RUN_HOOKS_FUNCTION),
        ...(jobs ? { jobs } : {}),
        ...(webhooks ? { webhooks } : {}),
        ...(threads ? { threads } : {}),
        ...(documents ? { documents } : {}),
      })
      return { workflows: await Promise.all(workflows.map(async name => await orNothing(handleOf(name)) ?? null)) }
    },
  })
  return { api: { resumeAfterRestore } }
}
