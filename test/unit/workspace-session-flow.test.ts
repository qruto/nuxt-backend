import { afterEach, describe, expect, it, vi } from 'vitest'
import { getBackendError } from '#hub/errors'
import { authFlow } from '../helpers/auth-flow'

// The workspace every new session activates, against real Better Auth: a
// sign-in through the code route, so the session hook runs inside a request
// as it does on a deployment.

afterEach(() => {
  vi.unstubAllEnvs()
})

const ADA = 'ada@example.com'

async function signIn(flow: Awaited<ReturnType<typeof authFlow>>, address = ADA) {
  const { code } = await flow.sendCode(address)
  return flow.post('/sign-in/email-otp', { email: address, otp: code, name: 'Ada' })
}

const slugs = (flow: Awaited<ReturnType<typeof authFlow>>) => flow.db.organization!.map(row => row.slug)

describe('the personal workspace', () => {
  it('is created on the first sign-in and activated on every session', async () => {
    const flow = await authFlow()
    expect((await signIn(flow)).status).toBe(200)
    const [user] = flow.db.user!
    const [workspace] = flow.db.organization!

    expect(workspace).toMatchObject({ slug: `personal-${String(user!.id).toLowerCase()}`, name: 'Ada\'s workspace' })
    expect(flow.db.member).toEqual([expect.objectContaining({ userId: user!.id, organizationId: workspace!.id, role: 'owner' })])
    expect(flow.db.session!.at(-1)).toMatchObject({ activeOrganizationId: workspace!.id })
  })

  it('is the user\'s again when they come back to it empty', async () => {
    const flow = await authFlow()
    await signIn(flow)
    const [workspace] = flow.db.organization!
    flow.db.member!.length = 0

    expect((await signIn(flow)).status).toBe(200)
    expect(flow.db.organization).toHaveLength(1)
    expect(flow.db.member).toEqual([expect.objectContaining({ organizationId: workspace!.id, role: 'owner' })])
    expect(flow.db.session!.at(-1)).toMatchObject({ activeOrganizationId: workspace!.id })
  })

  it('stays with whoever holds it now, and the user gets a new one under a slug of its own', async () => {
    const flow = await authFlow()
    await signIn(flow)
    const [user] = flow.db.user!
    const [handedOver] = flow.db.organization!
    flow.db.member![0]!.userId = 'someone-else'

    expect((await signIn(flow)).status).toBe(200)
    expect(new Set(slugs(flow)).size).toBe(2)
    expect(slugs(flow)[1]).toMatch(new RegExp(`^personal-${String(user!.id).toLowerCase()}-[0-9a-f]{8}$`))
    const mine = flow.db.member!.find(row => row.userId === user!.id)
    expect(mine).toMatchObject({ role: 'owner' })
    expect(mine!.organizationId).not.toBe(handedOver!.id)
  })
})

describe('the active workspace', () => {
  const active = (flow: Awaited<ReturnType<typeof authFlow>>, userId: string) => flow.db.session!.find(row => row.userId === userId)!.activeOrganizationId
  const workspaceOf = async (flow: Awaited<ReturnType<typeof authFlow>>, cookie: string, slug: string) =>
    await (await flow.post('/organization/create', { name: slug, slug }, { cookie })).json() as { id: string, slug: string }

  it('stays when a switch to one the account is not in is refused, by id or by slug', async () => {
    const flow = await authFlow()
    const ada = await flow.signedIn(ADA)
    const grace = await flow.signedIn('grace@example.com')
    const [home, theirs] = [await workspaceOf(flow, ada.cookie, 'home'), await workspaceOf(flow, grace.cookie, 'theirs')]
    await flow.post('/organization/set-active', { organizationId: home.id }, { cookie: ada.cookie })
    for (const body of [{ organizationId: theirs.id }, { organizationSlug: theirs.slug }]) {
      const refused = await flow.post('/organization/set-active', body, { cookie: ada.cookie })
      expect(refused.status).toBe(403)
      expect(await refused.json()).toMatchObject({ code: 'USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION' })
      expect(active(flow, ada.userId)).toBe(home.id)
    }
    expect((await flow.post('/organization/set-active', { organizationId: null }, { cookie: ada.cookie })).status).toBe(200)
    expect(active(flow, ada.userId)).toBeNull()
  })

  it('stays when an invitation is accepted, and is the joined one for a person who was in none', async () => {
    const flow = await authFlow()
    const root = await flow.signedIn('root@example.com')
    // An invitation goes only to an address that can receive it.
    const ada = await flow.signedIn('ada@acme.dev')
    const invited = async (name: string) => {
      const workspace = await workspaceOf(flow, root.cookie, name)
      const invitation = await (await flow.post('/organization/invite-member', { email: 'ada@acme.dev', role: 'member', organizationId: workspace.id }, { cookie: root.cookie })).json() as { id: string }
      return { workspace: workspace.id, invitation: invitation.id }
    }
    const home = await workspaceOf(flow, ada.cookie, 'home')
    await flow.post('/organization/set-active', { organizationId: home.id }, { cookie: ada.cookie })
    const first = await invited('first')
    expect((await flow.post('/organization/accept-invitation', { invitationId: first.invitation }, { cookie: ada.cookie })).status).toBe(200)
    expect(active(flow, ada.userId)).toBe(home.id)
    await flow.post('/organization/set-active', { organizationId: null }, { cookie: ada.cookie })
    const second = await invited('second')
    expect((await flow.post('/organization/accept-invitation', { invitationId: second.invitation }, { cookie: ada.cookie })).status).toBe(200)
    expect(active(flow, ada.userId)).toBe(second.workspace)
  })
})

describe('a refused sign-in', () => {
  it('leaves no workspace behind when the gate refuses the session', async () => {
    const canSignIn = vi.fn(async (_ctx: unknown, input: { purpose: string }) =>
      input.purpose === 'session' ? { allowed: false as const, message: 'Closed for maintenance.' } : true as const)
    const flow = await authFlow({ runtime: { canSignIn } as never })

    const response = await signIn(flow)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ message: 'Closed for maintenance.' })
    expect(flow.db.organization).toHaveLength(0)
    expect(flow.db.member).toHaveLength(0)
    expect(flow.db.session).toHaveLength(0)
  })

  it('leaves no workspace behind for a banned account: the ban check runs first', async () => {
    const flow = await authFlow()
    await flow.helpers.saveUser(flow.helpers.createUser({ email: ADA, name: 'Ada', emailVerified: true, banned: true }))

    const response = await signIn(flow)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'BANNED_USER' })
    expect(flow.db.organization).toHaveLength(0)
    expect(flow.db.member).toHaveLength(0)
  })

  it('tells a banned person when the ban ends, and nothing about an end when it has none', async () => {
    const ends = Date.UTC(2099, 11, 1, 14, 30)
    const flow = await authFlow()
    await flow.helpers.saveUser(flow.helpers.createUser({ email: ADA, name: 'Ada', emailVerified: true, banned: true, banExpires: new Date(ends) }))

    const response = await signIn(flow)
    expect(response.status).toBe(403)
    const body = await response.json() as Record<string, unknown>
    expect(body).toMatchObject({ code: 'BANNED_USER', message: 'This account is banned until 2099-12-01T14:30:00.000Z.' })
    expect(getBackendError({ error: { ...body, status: 403, statusText: 'Forbidden' } })).toEqual({
      code: 'forbidden',
      data: { reason: 'banned', until: ends },
      message: 'This account is banned until 2099-12-01 14:30 UTC.',
    })

    const forever = await authFlow()
    await forever.helpers.saveUser(forever.helpers.createUser({ email: ADA, name: 'Ada', emailVerified: true, banned: true }))
    const refused = await (await signIn(forever)).json() as Record<string, unknown>
    expect(refused).toMatchObject({ code: 'BANNED_USER', message: 'This account is banned.' })
    expect(getBackendError({ error: { ...refused, status: 403, statusText: 'Forbidden' } })).toEqual({
      code: 'forbidden',
      data: { reason: 'banned' },
      message: 'This account is banned.',
    })
  })

  it('names the minute a ban ends rounded up, so trying again at that minute gets in', async () => {
    const ends = Date.UTC(2099, 11, 1, 14, 30, 20)
    const flow = await authFlow()
    await flow.helpers.saveUser(flow.helpers.createUser({ email: ADA, name: 'Ada', emailVerified: true, banned: true, banExpires: new Date(ends) }))
    const body = await (await signIn(flow)).json() as Record<string, unknown>
    expect(getBackendError({ error: { ...body, status: 403, statusText: 'Forbidden' } })).toMatchObject({
      data: { reason: 'banned', until: ends },
      message: 'This account is banned until 2099-12-01 14:31 UTC.',
    })
  })

  it('shows the person the label, not an app\'s own banned sentence, which only loses the end', async () => {
    const flow = await authFlow({ build: { admin: { bannedUserMessage: 'Banned until next Tuesday.' } } as never })
    await flow.helpers.saveUser(flow.helpers.createUser({ email: ADA, name: 'Ada', emailVerified: true, banned: true, banExpires: new Date(Date.UTC(2099, 0, 1)) }))
    const body = await (await signIn(flow)).json() as Record<string, unknown>
    expect(body).toMatchObject({ code: 'BANNED_USER', message: 'Banned until next Tuesday.' })
    expect(getBackendError({ error: { ...body, status: 403, statusText: 'Forbidden' } })).toEqual({
      code: 'forbidden',
      data: { reason: 'banned' },
      message: 'This account is banned.',
    })
  })
})
