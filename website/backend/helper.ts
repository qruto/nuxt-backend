import { backendError } from 'nuxt-backend/server'
import { v } from 'convex/values'
import { backend, user } from './backend'
import { notes } from './library'
import './tryModels'
import { requireDemoPasskey, runPackaged } from './writersRoom'

// The writers' room's story helper: a chat (`backend.ai.chat`) that plans a
// three-panel strip with its writer, and reads the workspace's notes
// (library.ts) before each answer.

/** The longest message, in characters: a reply costs the same whatever it reads, so what it reads is bounded. */
const MESSAGE_MAX = 2_000

const helper = backend.ai.chat({
  name: 'helper',
  model: 'openai/gpt-5-mini',
  instructions: [
    'You help someone plan a comic strip of exactly three panels.',
    'A plan has a premise, the characters and a punchline: work out whichever is missing, one at a time.',
    'The library passages, when there are any, are the writer\'s own notes about their characters and places: keep to them, and name the note you used.',
    'Answer in at most 80 words of plain text, and end with one question or one suggestion.',
  ].join(' '),
  meter: 'credits',
  // A free workspace has 30 credits a month and a strip costs 30, so a reply is cheap, and always the same.
  cost: 1,
  // Short answers. The model thinks within this number too, so it leaves room for that.
  maxOutputTokens: 2_000,
  moderate: true,
  knowledge: notes,
})

export const { threads, messages, remove, reply } = helper

export const send = user.mutation({
  args: { text: v.string(), threadId: v.optional(v.string()) },
  returns: v.string(),
  sensitive: true,
  limit: false, // the chat's own function spends `ai`
  handler: async (ctx, args): Promise<string> => {
    requireDemoPasskey(ctx)
    if (args.text.trim().length > MESSAGE_MAX) throw backendError('invalid_input', { field: 'text', reason: 'too_long' })
    return await runPackaged(helper.send, ctx, args)
  },
})
