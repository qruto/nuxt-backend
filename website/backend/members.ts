import { components } from './_generated/api'
import type { QueryCtx } from './_generated/server'

/** Whether a person belongs to a workspace now, read fresh from the member table, as `member` functions read it. */
export async function isMember(ctx: Pick<QueryCtx, 'runQuery'>, workspaceId: string, userId: string): Promise<boolean> {
  const member = await ctx.runQuery(components.backend.adapter.findOne, {
    model: 'member',
    where: [{ field: 'organizationId', value: workspaceId }, { field: 'userId', value: userId }],
  })
  return member !== null
}
