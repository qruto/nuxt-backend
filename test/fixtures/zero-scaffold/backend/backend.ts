import { v } from 'convex/values'
import { defineBackend, MINUTE } from 'nuxt-backend/server'
import { internal } from './_generated/api'
import { internalMutation } from './_generated/server'
import { config } from './config.generated'

// The whole backend of an app on the zero-scaffold layout: one call, the
// packaged functions through the star, and what the app adds beside them.
// No `billing`, `ai`, `referrals` or `access` key: those domains answer as
// an app that never asked for them.

export * from 'nuxt-backend/api'

export const backend = defineBackend({
  ...config,
  // One list of administrators for every domain: an `operator` reads each console.
  admin: { adminRoles: ['admin', 'operator'] },
  flags: {
    betaNotes: { default: false, description: 'Notes shared with a workspace.' },
  },
  limits: {
    noteWrite: { kind: 'token bucket', rate: 10, period: MINUTE },
  },
  hooks: {
    // Each hook reads `backend` and `internal`, which this very call types.
    'user:created': (ctx, user) => backend.workflows.start(ctx, internal.backend.onSignup, { userId: user.id, email: user.email, name: user.name }),
    'user:deleted': async (ctx, user) => {
      await ctx.runMutation(internal.backend.forgetNotes, { userId: user.id })
    },
  },
})

export const { user, member, admin } = backend.functions

export const onSignup = backend.email.defineSequence({
  args: { userId: v.string(), email: v.string(), name: v.string() },
  steps: [
    { after: 3 * 24 * 60 * MINUTE, email: ({ email, name }) => ({ to: email, subject: 'How is it going?', text: `Hi ${name}, reply if anything is in your way.` }) },
  ],
})

export const forgetNotes = internalMutation({
  args: { userId: v.string() },
  returns: v.number(),
  handler: async (ctx, { userId }) => {
    const notes = await ctx.db.query('notes').withIndex('by_author', q => q.eq('authorId', userId)).collect()
    for (const note of notes) await ctx.db.delete(note._id)
    return notes.length
  },
})
