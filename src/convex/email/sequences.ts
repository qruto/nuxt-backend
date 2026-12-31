import { type FunctionReference, type GenericActionCtx, type GenericDataModel, type GenericMutationCtx, type internalMutationGeneric, makeFunctionReference, type PaginationOptions, type PaginationResult } from 'convex/server'
import { v } from 'convex/values'
import { DAY } from '@convex-dev/rate-limiter'
import { normalizeEmail } from '../core/tokens.js'
import { SWEEP_SEQUENCE_FUNCTION } from '../core/function-names.js'
import type { PackagedBuilders } from '../core/packaged.js'
import type { Email } from './index.js'
import { sendArgs } from './validators.js'

// The email domain's half of a sequence (`backend.email.defineSequence`,
// data/workflows.ts). Each run of one is a workflow, and the workflow
// component keeps a run until it is told to remove it: what it was started
// with, and every email it wrote. So a sequence is noted by its workflow's
// name when it sends, its finished runs are removed once a day while anyone
// is in it, and an erasure removes the runs of its person at once.

/** How often a sequence's finished runs are removed. */
const SWEEP_EVERY_MS = DAY
/** The runs one sweep reads: each it removes holds the emails it sent. */
const SWEEP_PAGE = 20
/** The runs an erasure reads at a time: their arguments only. */
const ERASURE_PAGE = 100

/** One run, as the workflow component lists it. */
interface SequenceRun {
  workflowId: string
  args: unknown
  /** How it ended; absent while it runs or waits. */
  runResult?: unknown
}

type Runs = FunctionReference<'query', 'internal', { name: string, order: 'asc' | 'desc', paginationOpts: PaginationOptions }, PaginationResult<SequenceRun>>

/** The component functions the sequences run on. */
export interface SequenceRefs {
  /** The workflow component (`components.backend.workflow.workflow`). */
  runs: {
    getStatus: FunctionReference<'query', 'internal', { workflowId: string }, { workflow: { name?: string } }>
    listByName: Runs
    cancel: FunctionReference<'mutation', 'internal', { workflowId: string }, null>
    cleanup: FunctionReference<'mutation', 'internal', { workflowId: string }, boolean>
  }
  noteSequence: FunctionReference<'mutation', 'internal', { name: string, sweepAt: number }, boolean>
  sequences: FunctionReference<'query', 'internal', Record<string, never>, string[]>
}

/** The functions the sequences run on. Internal: a sequence's workflow and the sweep itself call them. */
export interface SequencesApi {
  /** Sends one email of a sequence through `email.send`; with a `topic`, the person's choice and the sending rules count, and it carries its unsubscribe link. Internal. */
  sendSequenceEmail: ReturnType<typeof internalMutationGeneric>
  /** Removes the finished runs of one sequence, a page at a time, and comes back a day later while someone is in it. Internal. */
  sweepSequence: ReturnType<typeof internalMutationGeneric>
}

/** The person an erasure is for: an account, or an address without one. */
interface SequencePerson {
  userId?: string
  email?: string
}

/** What the sequences are built from. */
interface SequencesDeps {
  refs: SequenceRefs
  fn: PackagedBuilders
  send: Email['send']
}

/** Whether a run was started for `person`: by its `userId`, or by its `email` for a run that names no account. */
function isRunOf(args: unknown, person: SequencePerson): boolean {
  const { userId, email } = (args ?? {}) as { userId?: unknown, email?: unknown }
  if (typeof userId === 'string') return userId === person.userId
  return typeof email === 'string' && person.email !== undefined && normalizeEmail(email) === normalizeEmail(person.email)
}

/** The sequences' functions, and their part of an erasure. */
export function createSequences({ refs, fn, send }: SequencesDeps): { api: SequencesApi, forget: (ctx: Pick<GenericActionCtx<GenericDataModel>, 'runQuery' | 'runMutation'>, person: SequencePerson) => Promise<void> } {
  const sweepReference = makeFunctionReference<'mutation', { name: string, cursor?: string, waiting?: boolean }>(SWEEP_SEQUENCE_FUNCTION)

  /** Note a sequence, and schedule its next sweep unless one is ahead. */
  const scheduleSweep = async (ctx: GenericMutationCtx<GenericDataModel>, name: string): Promise<void> => {
    const sweepAt = Date.now() + SWEEP_EVERY_MS
    if (!await ctx.runMutation(refs.noteSequence, { name, sweepAt })) return
    await ctx.scheduler.runAt(sweepAt, sweepReference, { name })
  }

  const sendSequenceEmail = fn.mutation('sendSequenceEmail', {
    policy: { access: 'internal' },
    args: { ...sendArgs, topic: v.optional(v.string()), workflowId: v.string() },
    returns: v.union(v.string(), v.null()),
    handler: async (ctx: GenericMutationCtx<GenericDataModel>, { workflowId, ...message }): Promise<string | null> => {
      const { workflow } = await ctx.runQuery(refs.runs.getStatus, { workflowId })
      if (workflow.name) await scheduleSweep(ctx, workflow.name)
      return send(ctx, message)
    },
  })

  const sweepSequence = fn.mutation('sweepSequence', {
    policy: { access: 'internal' },
    args: { name: v.string(), cursor: v.optional(v.string()), waiting: v.optional(v.boolean()) },
    returns: v.null(),
    handler: async (ctx: GenericMutationCtx<GenericDataModel>, args): Promise<null> => {
      const { name, cursor = null } = args
      const runs = await ctx.runQuery(refs.runs.listByName, { name, order: 'asc', paginationOpts: { cursor, numItems: SWEEP_PAGE } })
      const finished = runs.page.filter(run => run.runResult !== undefined)
      for (const { workflowId } of finished) await ctx.runMutation(refs.runs.cleanup, { workflowId })
      const waiting = args.waiting === true || finished.length < runs.page.length
      if (!runs.isDone) await ctx.scheduler.runAfter(0, sweepReference, { name, cursor: runs.continueCursor, waiting })
      else if (waiting) await scheduleSweep(ctx, name)
      return null
    },
  })

  /** Cancel and remove every run of one sequence that is `person`'s. */
  const forgetRuns = async (ctx: Pick<GenericActionCtx<GenericDataModel>, 'runQuery' | 'runMutation'>, name: string, person: SequencePerson): Promise<void> => {
    for (let cursor: string | null = null, done = false; !done;) {
      const runs: PaginationResult<SequenceRun> = await ctx.runQuery(refs.runs.listByName, { name, order: 'asc', paginationOpts: { cursor, numItems: ERASURE_PAGE } })
      for (const { workflowId, runResult } of runs.page.filter(run => isRunOf(run.args, person))) {
        if (runResult === undefined) await ctx.runMutation(refs.runs.cancel, { workflowId })
        await ctx.runMutation(refs.runs.cleanup, { workflowId })
      }
      cursor = runs.continueCursor
      done = runs.isDone
    }
  }

  return {
    api: { sendSequenceEmail, sweepSequence } as SequencesApi,
    forget: async (ctx, person) => {
      for (const name of await ctx.runQuery(refs.sequences, {})) await forgetRuns(ctx, name, person)
    },
  }
}
