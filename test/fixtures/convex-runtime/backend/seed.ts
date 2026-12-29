import { componentsGeneric, internalMutationGeneric } from 'convex/server'
import type { ComponentApi } from 'nuxt-backend/_generated/component'

const { backend } = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }

/** The account the run acts as, and its session: the packaged functions read both rows. */
export const user = internalMutationGeneric({
  args: {},
  handler: async (ctx) => {
    const now = Date.now()
    const row = await ctx.runMutation(backend.adapter.create, { input: { model: 'user', data: { name: 'Ada', email: 'ada@example.com', emailVerified: true, createdAt: now, updatedAt: now } } })
    const userId = (row as { _id: string })._id
    const session = await ctx.runMutation(backend.adapter.create, { input: { model: 'session', data: { userId, token: 'convex-runtime', createdAt: now, updatedAt: now, expiresAt: now + 60 * 60_000 } } })
    return { userId, sessionId: (session as { _id: string })._id }
  },
})
