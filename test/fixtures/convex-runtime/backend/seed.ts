import { componentsGeneric, internalMutationGeneric } from 'convex/server'
import type { ComponentApi } from 'nuxt-backend/_generated/component'

const { backend } = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }

/** The account the run acts as: the packaged functions read its row. */
export const user = internalMutationGeneric({
  args: {},
  handler: async (ctx) => {
    const now = Date.now()
    const row = await ctx.runMutation(backend.adapter.create, { input: { model: 'user', data: { name: 'Ada', email: 'ada@example.com', emailVerified: true, createdAt: now, updatedAt: now } } })
    return (row as { _id: string })._id
  },
})
