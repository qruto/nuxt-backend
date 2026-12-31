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

/** The address of a person's account: whoever calls as an API key or an assistant has no `ctx.user` to read it from. */
export async function emailOf(ctx: Pick<QueryCtx, 'runQuery'>, userId: string): Promise<string> {
  const user = await ctx.runQuery(components.backend.adapter.findOne, { model: 'user', where: [{ field: '_id', value: userId }] })
  return (user as { email?: string } | null)?.email ?? ''
}
