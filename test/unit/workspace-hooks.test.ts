import { afterEach, describe, expect, it, vi } from 'vitest'
import { backendError } from 'nuxt-backend/server'
import { authFlow } from '../helpers/auth-flow'

// The workspace hooks over the real auth instance: each runs once for what
// happened, whichever way it came about, with the request's ctx and the
// workspace in the package's own shape.

type Flow = Awaited<ReturnType<typeof authFlow>>

/** A flow whose hooks note what they hear, as `name workspace user role`. */
async function heardFlow(runtime: Record<string, unknown> = {}) {
  const heard: string[] = []
  const note = (name: string) => vi.fn(async (_ctx: unknown, { workspace, userId, role }: { workspace: { slug: string }, userId: string, role?: string }) => {
    heard.push([name, workspace.slug, userId, ...(role ? [role] : [])].join(' '))
  })
  const hooks = { onWorkspaceCreated: note('created'), onWorkspaceDeleted: note('deleted'), onMemberAdded: note('added'), onMemberRemoved: note('removed') }
  const flow = await authFlow({ runtime: { ...hooks, ...runtime } as never })
  return { flow, heard, hooks }
}

const json = async <T>(response: Response): Promise<T> => {
  expect(response.ok, `${response.status} ${await response.clone().text()}`).toBe(true)
  return response.json() as Promise<T>
}

/** Grace's workspace, with Ada in it. */
async function shared(flow: Flow) {
  const grace = await flow.signedIn('grace@example.com')
  const ada = await flow.signedIn('ada@example.com')
  const workspace = await json<{ id: string }>(await flow.post('/organization/create', { name: 'Acme', slug: 'acme' }, { cookie: grace.cookie }))
  const invitation = await json<{ id: string }>(await flow.post('/organization/invite-member', { email: 'ada@example.com', role: 'member', organizationId: workspace.id }, { cookie: grace.cookie }))
  await json(await flow.post('/organization/accept-invitation', { invitationId: invitation.id }, { cookie: ada.cookie }))
  return { grace, ada, workspace }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('the workspace hooks', () => {
  it('hear of the personal workspace a first sign-in makes, once, with its owner', async () => {
    const { flow, heard, hooks } = await heardFlow()
    const { userId } = await flow.signInWithCode('ada@example.com')
    const slug = `personal-${userId.toLowerCase()}`
    expect(heard).toEqual([`added ${slug} ${userId} owner`, `created ${slug} ${userId}`])
    expect(hooks.onWorkspaceCreated).toHaveBeenCalledWith(flow.runtime.ctx, { workspace: { id: flow.db.organization![0]!.id, name: expect.any(String), slug }, userId })
    // The next sign-in opens it: nothing happened to tell of.
    await flow.signInWithCode('ada@example.com')
    expect(heard).toHaveLength(2)
  })

  it('hear of a workspace a person makes, and of each member who joins it', async () => {
    const { flow, heard } = await heardFlow()
    const { grace, ada } = await shared(flow)
    expect(heard.filter(line => line.includes(' acme '))).toEqual([`added acme ${grace.userId} owner`, `created acme ${grace.userId}`, `added acme ${ada.userId} member`])
  })

  it('hear of a member who is removed', async () => {
    const { flow, heard, hooks } = await heardFlow()
    const { grace, ada, workspace } = await shared(flow)
    await json(await flow.post('/organization/remove-member', { memberIdOrEmail: 'ada@example.com', organizationId: workspace.id }, { cookie: grace.cookie }))
    expect(heard.filter(line => line.startsWith('removed'))).toEqual([`removed acme ${ada.userId} member`])
    expect(hooks.onMemberRemoved).toHaveBeenCalledWith(flow.runtime.ctx, { workspace: { id: workspace.id, name: 'Acme', slug: 'acme' }, userId: ada.userId, role: 'member' })
  })

  // Better Auth runs its own hook for a removal alone: before 0.7 an app never heard of a member who left.
  it('hear of a member who leaves, and not of one who may not', async () => {
    const { flow, heard } = await heardFlow()
    const { grace, ada, workspace } = await shared(flow)
    expect((await flow.post('/organization/leave', { organizationId: workspace.id }, { cookie: grace.cookie })).ok).toBe(false)
    expect(heard.filter(line => line.startsWith('removed'))).toEqual([])
    await json(await flow.post('/organization/leave', { organizationId: workspace.id }, { cookie: ada.cookie }))
    expect(heard.filter(line => line.startsWith('removed'))).toEqual([`removed acme ${ada.userId} member`])
  })

  it('find the caller in another workspace once they left or deleted the one they were in', async () => {
    const { flow, heard } = await heardFlow()
    // Each opens a personal workspace at their first sign-in.
    const [grace, ada] = [await flow.signInWithCode('grace@example.com'), await flow.signInWithCode('ada@example.com')]
    const workspace = await json<{ id: string }>(await flow.post('/organization/create', { name: 'Acme', slug: 'acme' }, { cookie: grace.cookie }))
    const invitation = await json<{ id: string }>(await flow.post('/organization/invite-member', { email: 'ada@example.com', role: 'member', organizationId: workspace.id }, { cookie: grace.cookie }))
    await json(await flow.post('/organization/accept-invitation', { invitationId: invitation.id }, { cookie: ada.cookie }))
    const active = async (cookie: string) => (await json<{ session: { activeOrganizationId: string | null } }>(await flow.get('/get-session', { cookie }))).session.activeOrganizationId
    const own = (userId: string) => flow.db.organization!.find(row => row.slug === `personal-${userId.toLowerCase()}`)?.id
    await json(await flow.post('/organization/set-active', { organizationId: workspace.id }, { cookie: ada.cookie }))
    await json(await flow.post('/organization/leave', { organizationId: workspace.id }, { cookie: ada.cookie }))
    expect(await active(ada.cookie)).toBe(own(ada.userId))
    expect(await active(grace.cookie)).toBe(workspace.id)
    await json(await flow.post('/organization/delete', { organizationId: workspace.id }, { cookie: grace.cookie }))
    expect(await active(grace.cookie)).toBe(own(grace.userId))
    // The last one: a personal workspace is made, and told of, as a sign-in's is.
    heard.length = 0
    const last = own(grace.userId)!
    await json(await flow.post('/organization/delete', { organizationId: last }, { cookie: grace.cookie }))
    expect(await active(grace.cookie)).toBe(own(grace.userId))
    expect(own(grace.userId)).not.toBe(last)
    expect(heard.map(line => line.split(' ')[0])).toEqual(['deleted', 'added', 'created'])
  })

  it('hear of a workspace that is deleted, once its erasure started, whatever became of that', async () => {
    const { flow, heard, hooks } = await heardFlow()
    const forget = vi.mocked(flow.runtime.account!.forget)
    const { grace, workspace } = await shared(flow)
    forget.mockImplementationOnce(async (_ctx, target) => {
      heard.push(`erased ${JSON.stringify(target)}`)
      return { deleted: [], left: [] }
    })
    await json(await flow.post('/organization/delete', { organizationId: workspace.id }, { cookie: grace.cookie }))
    expect(heard.filter(line => line.startsWith('erased') || line.startsWith('deleted'))).toEqual([`erased {"workspaceId":"${workspace.id}"}`, `deleted acme ${grace.userId}`])
    expect(hooks.onWorkspaceDeleted).toHaveBeenCalledWith(flow.runtime.ctx, { workspace: { id: workspace.id, name: 'Acme', slug: 'acme' }, userId: grace.userId })
    // An erasure that cannot start is logged, and fails nothing: the workspace is gone.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const next = await json<{ id: string }>(await flow.post('/organization/create', { name: 'Next', slug: 'next' }, { cookie: grace.cookie }))
    forget.mockRejectedValueOnce(new Error('down'))
    await json(await flow.post('/organization/delete', { organizationId: next.id }, { cookie: grace.cookie }))
    expect(heard.at(-1)).toBe(`deleted next ${grace.userId}`)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('account.erasure_failed'), expect.anything())
  })

  it('that throw fail the request, with a refusal\'s own status, and billing still hears of the workspace', async () => {
    const listener = vi.fn(async () => {})
    const { flow } = await heardFlow({ entityCreated: () => [listener] })
    const grace = await flow.signedIn('grace@example.com')
    listener.mockClear()
    ;(flow.runtime as { onWorkspaceCreated: unknown }).onWorkspaceCreated = async () => {
      throw backendError('forbidden', { reason: 'too_many_workspaces' })
    }
    const refused = await flow.post('/organization/create', { name: 'Acme', slug: 'acme' }, { cookie: grace.cookie })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ code: 'forbidden', reason: 'too_many_workspaces' })
    const made = flow.db.organization!.find(row => row.slug === 'acme')!
    expect(listener).toHaveBeenCalledExactlyOnceWith(flow.runtime.ctx, { kind: 'workspace', id: made.id })
  })
})
