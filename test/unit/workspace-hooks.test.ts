import { afterEach, describe, expect, it, vi } from 'vitest'
import { backendError } from 'nuxt-backend/server'
import type { AuthBuildOptions, WorkspaceOptions } from '../../src/convex/auth/types'
import { authFlow } from '../helpers/auth-flow'

// The workspace hooks over the real auth instance: each runs once for what
// happened, whichever way it came about, with the request's ctx and the
// workspace in the package's own shape.

type Flow = Awaited<ReturnType<typeof authFlow>>

/** A flow whose hooks note what they hear, as `name workspace user role`. */
async function heardFlow(runtime: Record<string, unknown> = {}, build?: AuthBuildOptions) {
  const heard: string[] = []
  const note = (name: string) => vi.fn(async (_ctx: unknown, { workspace, userId, role }: { workspace: { slug: string }, userId: string, role?: string }) => {
    heard.push([name, workspace.slug, userId, ...(role ? [role] : [])].join(' '))
  })
  const hooks = { onWorkspaceCreated: note('created'), onWorkspaceDeleted: note('deleted'), onMemberAdded: note('added'), onMemberRemoved: note('removed') }
  const flow = await authFlow({ runtime: { ...hooks, ...runtime } as never, ...(build ? { build } : {}) })
  return { flow, heard, hooks }
}

const json = async <T>(response: Response): Promise<T> => {
  expect(response.ok, `${response.status} ${await response.clone().text()}`).toBe(true)
  return response.json() as Promise<T>
}

/** Grace's workspace, with Ada in it. */
async function shared(flow: Flow) {
  const grace = await flow.signedIn('grace@acme.dev')
  const ada = await flow.signedIn('ada@acme.dev')
  const workspace = await json<{ id: string }>(await flow.post('/organization/create', { name: 'Acme', slug: 'acme' }, { cookie: grace.cookie }))
  const invitation = await json<{ id: string }>(await flow.post('/organization/invite-member', { email: 'ada@acme.dev', role: 'member', organizationId: workspace.id }, { cookie: grace.cookie }))
  await json(await flow.post('/organization/accept-invitation', { invitationId: invitation.id }, { cookie: ada.cookie }))
  return { grace, ada, workspace }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('a workspace\'s slug', () => {
  /** The component's answer: `mine` belongs to someone else, and anything else is lower-cased. */
  const acceptSlug = vi.fn(async (_ctx: unknown, slug: string) => slug.toLowerCase() === 'mine' ? null : slug.toLowerCase())

  it('is stored as the component accepts it, when it is made and when it changes', async () => {
    const { flow, heard } = await heardFlow({ acceptSlug })
    const grace = await flow.signedIn('grace@acme.dev')
    const made = await json<{ id: string, slug: string }>(await flow.post('/organization/create', { name: 'Acme', slug: 'Acme' }, { cookie: grace.cookie }))
    expect(made.slug).toBe('acme')
    expect(heard).toContain(`created acme ${grace.userId}`)
    const update = (data: Record<string, unknown>) => flow.post('/organization/update', { organizationId: made.id, data }, { cookie: grace.cookie })
    expect(await json(await update({ slug: 'Studio' }))).toMatchObject({ slug: 'studio' })
    expect(acceptSlug).toHaveBeenLastCalledWith(flow.runtime.ctx, 'Studio', made.id)
    acceptSlug.mockClear()
    expect(await json(await update({ name: 'Studio' }))).toMatchObject({ name: 'Studio', slug: 'studio' })
    expect(acceptSlug).not.toHaveBeenCalled()
  })

  it('another workspace has or had is refused on `slug`, by the check for it too', async () => {
    const { flow } = await heardFlow({ acceptSlug })
    const grace = await flow.signedIn('grace@acme.dev')
    const made = await json<{ id: string }>(await flow.post('/organization/create', { name: 'Acme', slug: 'acme' }, { cookie: grace.cookie }))
    const refused = [
      await flow.post('/organization/create', { name: 'Mine', slug: 'Mine' }, { cookie: grace.cookie }),
      await flow.post('/organization/update', { organizationId: made.id, data: { slug: 'mine' } }, { cookie: grace.cookie }),
      await flow.post('/organization/check-slug', { slug: 'mine' }, { cookie: grace.cookie }),
    ]
    for (const response of refused) {
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ code: 'invalid_input', field: 'slug' })
    }
    expect(flow.db.organization!.filter(row => row.slug === 'mine')).toEqual([])
    expect(await json(await flow.post('/organization/check-slug', { slug: 'free' }, { cookie: grace.cookie }))).toEqual({ status: true })
    // Who is not signed in learns nothing of it.
    expect((await flow.post('/organization/check-slug', { slug: 'mine' })).status).toBe(401)
  })
})

describe('the app\'s own rules', () => {
  it('say who creates a workspace, in the app\'s words, and a sign-in\'s personal one asks none', async () => {
    const canCreate = vi.fn<NonNullable<WorkspaceOptions['canCreate']>>(async (_ctx, { slug }) => slug === 'pro' ? true : { allowed: false, message: 'Teams are part of Pro.' })
    const { flow } = await heardFlow({}, { workspaces: { canCreate } })
    const ada = await flow.signInWithCode('ada@acme.dev')
    expect(flow.db.organization).toHaveLength(1)
    expect(canCreate).not.toHaveBeenCalled()
    const refused = await flow.post('/organization/create', { name: 'Acme', slug: 'Acme' }, { cookie: ada.cookie })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ code: 'forbidden', reason: 'workspace_refused', message: 'Teams are part of Pro.' })
    expect(canCreate).toHaveBeenLastCalledWith(flow.runtime.ctx, { userId: ada.userId, email: 'ada@acme.dev', name: 'Acme', slug: 'Acme' })
    expect(flow.db.organization).toHaveLength(1)
    expect(await json(await flow.post('/organization/create', { name: 'Pro', slug: 'pro' }, { cookie: ada.cookie }))).toMatchObject({ slug: 'pro' })
  })

  it('say no in the package\'s words when they bring none', async () => {
    const { flow } = await heardFlow({}, { workspaces: { canCreate: async () => ({ allowed: false }), canInvite: async () => ({ allowed: false }) } })
    const grace = await flow.signInWithCode('grace@acme.dev')
    expect(await (await flow.post('/organization/create', { name: 'Acme', slug: 'acme' }, { cookie: grace.cookie })).json()).toMatchObject({ code: 'forbidden', reason: 'workspace_refused', message: expect.any(String) })
    const invited = await flow.post('/organization/invite-member', { email: 'ada@acme.dev', role: 'member', organizationId: flow.db.organization![0]!.id }, { cookie: grace.cookie })
    expect(await invited.json()).toMatchObject({ code: 'forbidden', reason: 'invitation_refused' })
    expect(flow.db.invitation).toEqual([])
  })

  it('hear how a person is invited: by email here', async () => {
    const canInvite = vi.fn<NonNullable<WorkspaceOptions['canInvite']>>(async () => true)
    const { flow } = await heardFlow({}, { workspaces: { canInvite } })
    const { grace, workspace } = await shared(flow)
    expect(canInvite).toHaveBeenCalledExactlyOnceWith(flow.runtime.ctx, { via: 'email', email: 'ada@acme.dev', role: 'member', workspaceId: workspace.id, inviterId: grace.userId })
  })
})

describe('the invite link of a workspace', () => {
  it('closes once a member is taken out, who may still hold it, and stays when one leaves', async () => {
    const closeInviteLink = vi.fn(async () => {})
    const { flow } = await heardFlow({ closeInviteLink })
    const { grace, ada, workspace } = await shared(flow)
    await json(await flow.post('/organization/leave', { organizationId: workspace.id }, { cookie: ada.cookie }))
    expect(closeInviteLink).not.toHaveBeenCalled()
    const invitation = await json<{ id: string }>(await flow.post('/organization/invite-member', { email: 'ada@acme.dev', role: 'member', organizationId: workspace.id }, { cookie: grace.cookie }))
    await json(await flow.post('/organization/accept-invitation', { invitationId: invitation.id }, { cookie: ada.cookie }))
    await json(await flow.post('/organization/remove-member', { memberIdOrEmail: 'ada@acme.dev', organizationId: workspace.id }, { cookie: grace.cookie }))
    expect(closeInviteLink).toHaveBeenCalledExactlyOnceWith(flow.runtime.ctx, workspace.id)
  })
})

describe('the workspace hooks', () => {
  it('hear of the personal workspace a first sign-in makes, once, with its owner', async () => {
    const { flow, heard, hooks } = await heardFlow()
    const { userId } = await flow.signInWithCode('ada@acme.dev')
    const slug = `personal-${userId.toLowerCase()}`
    expect(heard).toEqual([`added ${slug} ${userId} owner`, `created ${slug} ${userId}`])
    expect(hooks.onWorkspaceCreated).toHaveBeenCalledWith(flow.runtime.ctx, { workspace: { id: flow.db.organization![0]!.id, name: expect.any(String), slug }, userId })
    // The next sign-in opens it: nothing happened to tell of.
    await flow.signInWithCode('ada@acme.dev')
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
    await json(await flow.post('/organization/remove-member', { memberIdOrEmail: 'ada@acme.dev', organizationId: workspace.id }, { cookie: grace.cookie }))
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
    const [grace, ada] = [await flow.signInWithCode('grace@acme.dev'), await flow.signInWithCode('ada@acme.dev')]
    const workspace = await json<{ id: string }>(await flow.post('/organization/create', { name: 'Acme', slug: 'acme' }, { cookie: grace.cookie }))
    const invitation = await json<{ id: string }>(await flow.post('/organization/invite-member', { email: 'ada@acme.dev', role: 'member', organizationId: workspace.id }, { cookie: grace.cookie }))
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
    const grace = await flow.signedIn('grace@acme.dev')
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
