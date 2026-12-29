import { backendError } from 'nuxt-backend/server'
import { streamText } from 'ai'
import { v } from 'convex/values'
import { backend, user } from './backend'
import './tryModels'
import { requireDemoPasskey, runPackaged } from './writersRoom'

// The writers' room's script: one sentence or two for each of a strip's three
// panels, written while you watch (`backend.ai.stream`). Convex answers
// `/ai/stream` from http.ts, which the package manages: it imports each file
// that defines a stream, this one among them, so that the route knows it.

/** The longest idea, in characters: the same as a strip's (strips.create). */
const IDEA_MAX = 200

const script = backend.ai.stream({
  name: 'script',
  meter: 'credits',
  cost: 1,
  model: 'openai/gpt-5-mini',
  args: { idea: v.string() },
  moderate: ({ idea }) => ({ text: idea }),
  handler: async (ctx, { idea }, { append }) => {
    const { textStream } = streamText({
      model: ctx.model(),
      instructions: [
        'You write the script of a comic strip with exactly three panels, from the idea you are given.',
        'Answer with three lines of plain text and nothing else, numbered "1. ", "2. " and "3. ", one for each panel.',
        'Each line says in one or two short sentences what the panel shows and what anyone in it says. The third is the punchline.',
      ].join(' '),
      prompt: `The idea: ${idea}`,
      maxOutputTokens: 1_500,
      // Three lines need little thinking, and it counts against the same number.
      providerOptions: { openai: { reasoningEffort: 'low' } },
    })
    for await (const chunk of textStream) await append(chunk)
  },
})

export const { body } = script

export const start = user.action({
  args: { idea: v.string() },
  returns: v.object({ streamId: v.string() }),
  sensitive: true,
  limit: false, // the stream's own function spends `ai`
  handler: async (ctx, args): Promise<{ streamId: string }> => {
    requireDemoPasskey(ctx)
    const idea = args.idea.trim()
    if (idea.length < 1 || idea.length > IDEA_MAX) throw backendError('invalid_input', { field: 'idea', reason: 'idea_length' })
    return await runPackaged(script.start, ctx, { idea })
  },
})
