import type { GenericDataModel, GenericMutationCtx, internalMutationGeneric } from 'convex/server'
import { v } from 'convex/values'
import type { PackagedBuilders } from '../core/packaged.js'
import type { Email } from './index.js'
import { sendArgs } from './validators.js'

// The email domain's half of a sequence (`backend.email.defineSequence`,
// data/workflows.ts): what a step of its workflow cannot do itself, as a
// function of the app the workflow calls by name.

/** The functions the sequences run on. Internal: a sequence's workflow calls them. */
export interface SequencesApi {
  /** Sends a sequence's email under a topic, through `email.send`: the person's choice and the sending rules count, and it carries its unsubscribe link. Internal. */
  sendSequenceEmail: ReturnType<typeof internalMutationGeneric>
}

/** What the sequences' functions are built from. */
interface SequencesDeps {
  fn: PackagedBuilders
  send: Email['send']
}

/** The functions `defineSequence`'s workflows call. */
export function createSequences({ fn, send }: SequencesDeps): SequencesApi {
  const sendSequenceEmail = fn.mutation('sendSequenceEmail', {
    policy: { access: 'internal' },
    args: { ...sendArgs, topic: v.string() },
    returns: v.union(v.string(), v.null()),
    handler: async (ctx: GenericMutationCtx<GenericDataModel>, args): Promise<string | null> => send(ctx, args),
  })
  return { sendSequenceEmail } as SequencesApi
}
