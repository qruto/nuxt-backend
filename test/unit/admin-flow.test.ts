import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAccessControl } from 'better-auth/plugins/access'
import { admin } from 'better-auth/plugins'
import { adminAc, defaultStatements, userAc } from 'better-auth/plugins/admin/access'
import { IMPERSONATION_TTL } from '#hub/constants'
import { getBackendError } from '#hub/errors'
import { administratorsOf, impersonationSeconds } from '../../src/convex/auth/plugins'
import type { AuthBuildOptions } from '../../src/convex/auth/types'
import { isAdministrator } from '../../src/convex/core/policy'
import { authFlow } from '../helpers/auth-flow'

// The administrator's routes, against real Better Auth (test/helpers/
// auth-flow.ts): an impersonation is short and never of an administrator,
// whatever the app's roles grant, and a ban or its end lands on the
// activity trail without the reason given.

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** The app's audit instance, recording what the auth layer hands it. */
function recorder() {
  const events: Array<Record<string, unknown>> = []
  const audit = {
    recordBackendEvent: vi.fn(async (_ctx: unknown, event: Record<string, unknown>) => {
      events.push(event)
      return { id: `evt_${events.length}`, deliveries: { inApp: false, email: false } }
    }),
    forgetSubject: vi.fn(async () => {}),
  }
  return { audit, of: (type: string) => events.filter(event => event.type === type) }
}

/** What a refused route answers, as the client reads it. */
async function refusal(response: Response) {
  return getBackendError({ error: { status: response.status, ...await response.json() as Record<string, unknown> } })
}

/** Roles of an app that lets its administrators impersonate each other, as Better Auth allows. */
function permissiveRoles() {
  const ac = createAccessControl(defaultStatements)
  return {
    ac,
    roles: {
      admin: ac.newRole({ ...adminAc.statements, user: [...adminAc.statements.user, 'impersonate-admins'] }),
      user: ac.newRole({ ...userAc.statements }),
    },
  }
}

describe('an impersonation', () => {
  it('lasts thirty minutes at most', async () => {
    const flow = await authFlow({ build: { admin: { impersonationSessionDuration: 3600 } } })
    const ada = await flow.signedIn('ada@example.com')
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const started = Date.now()
    const response = await flow.post('/admin/impersonate-user', { userId: ada.userId }, { cookie: root.cookie })
    expect(response.status).toBe(200)
    const { session } = await response.json() as { session: { expiresAt: string, impersonatedBy: string } }
    expect(session.impersonatedBy).toBe(root.userId)
    const lasts = new Date(session.expiresAt).getTime() - started
    expect(lasts).toBeLessThanOrEqual(IMPERSONATION_TTL + 5_000)
    expect(lasts).toBeGreaterThan(IMPERSONATION_TTL - 60_000)
  })

  describe('ends when it was to end, counted from its start', () => {
    type Flow = Awaited<ReturnType<typeof authFlow>>
    type SignedIn = Awaited<ReturnType<Flow['signedIn']>>
    const MINUTE = 60_000
    afterEach(() => vi.useRealTimers())

    /** A visit opened now, and its credential as a script sends it: the session token alone, with none of the visit's cookies. */
    async function visit(build: AuthBuildOptions = {}) {
      vi.useFakeTimers({ toFake: ['Date'] })
      const flow = await authFlow({ build })
      const ada = await flow.signedIn('ada@example.com')
      const root = await flow.signedIn('root@example.com', { role: 'admin' })
      const start = Date.now()
      const response = await flow.post('/admin/impersonate-user', { userId: ada.userId }, { cookie: root.cookie })
      const { session: { token } } = await response.json() as { session: { token: string } }
      const row = () => flow.db.session!.find(session => session.token === token)
      const read = async () => (await (await flow.get('/get-session', { bearer: token })).json() as { session: { expiresAt: string } } | null)
      return { flow, root, ada, start, token, row, read }
    }

    it.each([
      ['the package\'s thirty minutes', {}, 30],
      ['the app\'s own ten', { admin: { impersonationSessionDuration: 600 } }, 10],
      ['the app\'s own admin plugin\'s forty', { authOptions: { plugins: [admin({ impersonationSessionDuration: 2400 })] } }, 40],
    ])('after %s, however often it is read', async (_name, build, minutes) => {
      const { flow, start, token, row, read } = await visit(build as AuthBuildOptions)
      const end = start + minutes * MINUTE
      for (const at of [1, minutes / 2, minutes - 1]) {
        vi.setSystemTime(start + at * MINUTE)
        expect(new Date((await read())!.session.expiresAt).getTime()).toBe(end)
        expect((await flow.get('/convex/token', { bearer: token })).status).toBe(200)
        expect(new Date(row()!.expiresAt as Date).getTime()).toBe(end)
      }
      vi.setSystemTime(end + 1000)
      expect(await read()).toBeNull()
      expect((await flow.get('/convex/token', { bearer: token })).status).toBe(401)
    })

    it('also where its row was already moved further', async () => {
      const { flow, start, token, row, read } = await visit()
      row()!.expiresAt = new Date(start + 7 * 24 * 60 * MINUTE)
      vi.setSystemTime(start + 31 * MINUTE)
      expect((await flow.get('/organization/list', { bearer: token })).status).toBe(401)
      expect(await read()).toBeNull()
    })

    it('in a function too: its token never outlives it', async () => {
      const { flow, start, token } = await visit()
      const expires = async () => {
        const { token: jwt } = await (await flow.get('/convex/token', { bearer: token })).json() as { token: string }
        return (JSON.parse(atob(jwt.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { exp: number }).exp * 1000
      }
      expect(await expires()).toBeLessThanOrEqual(start + 15 * MINUTE)
      vi.setSystemTime(start + 25 * MINUTE)
      expect(await expires()).toBeLessThanOrEqual(start + 30 * MINUTE)
      expect(await expires()).toBeGreaterThan(start + 29 * MINUTE)
    })

    it.each([
      ['is banned', async (flow, root, boss) => flow.post('/admin/ban-user', { userId: root.userId }, { cookie: boss.cookie })],
      ['is demoted', async (flow, root, boss) => flow.post('/admin/set-role', { userId: root.userId, role: 'user' }, { cookie: boss.cookie })],
      ['is demoted by an edit of the account', async (flow, root, boss) => flow.post('/admin/update-user', { userId: root.userId, data: { role: 'user' } }, { cookie: boss.cookie })],
      ['is deleted', async (flow, root, boss) => flow.post('/admin/remove-user', { userId: root.userId }, { cookie: boss.cookie })],
      ['is signed out everywhere', async (flow, root, boss) => flow.post('/admin/revoke-user-sessions', { userId: root.userId }, { cookie: boss.cookie })],
    ] as Array<[string, (flow: Flow, root: SignedIn, boss: SignedIn) => Promise<Response>]>)('at once when its administrator %s', async (_name, act) => {
      const { flow, root, ada, row, token } = await visit()
      const boss = await flow.signedIn('boss@example.com', { role: 'admin' })
      const own = () => flow.db.session!.filter(session => session.userId === ada.userId && !session.impersonatedBy).length
      const before = own()
      expect((await act(flow, root, boss)).status).toBe(200)
      expect(row()).toBeUndefined()
      expect((await flow.get('/convex/token', { bearer: token })).status).toBe(401)
      // The account's own sessions, and another administrator's, stay.
      expect(own()).toBe(before)
      expect((await flow.get('/get-session', { bearer: boss.token })).status).toBe(200)
    })

    it('not when its administrator changes to another administrator role, or an account of another name', async () => {
      const { flow, root, ada, row } = await visit()
      const boss = await flow.signedIn('boss@example.com', { role: 'admin' })
      expect((await flow.post('/admin/set-role', { userId: root.userId, role: ['admin', 'user'] }, { cookie: boss.cookie })).status).toBe(200)
      expect((await flow.post('/admin/set-role', { userId: ada.userId, role: 'user' }, { cookie: boss.cookie })).status).toBe(200)
      expect(row()).toBeDefined()
    })

    it('while a person\'s own session is renewed as before', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const flow = await authFlow()
      const ada = await flow.signedIn('ada@example.com')
      const before = new Date(flow.db.session![0]!.expiresAt as Date).getTime()
      vi.setSystemTime(Date.now() + 2 * 24 * 60 * MINUTE)
      expect((await flow.get('/get-session', { bearer: ada.token })).status).toBe(200)
      expect(new Date(flow.db.session![0]!.expiresAt as Date).getTime()).toBeGreaterThan(before)
    })
  })

  it('takes an administrator role Better Auth\'s roles leave undefined, and lets it use the admin routes', async () => {
    const flow = await authFlow({ build: { admin: { adminRoles: ['admin', 'operator'] } } })
    const operator = await flow.signedIn('operator@example.com', { role: 'operator' })
    const member = await flow.signedIn('member@example.com')
    expect((await flow.get('/admin/list-users', { cookie: operator.cookie })).status).toBe(200)
    expect((await flow.get('/admin/list-users', { cookie: member.cookie })).status).toBe(403)
  })

  it('leaves the `admin` role no use of the admin routes once `adminRoles` leaves it out', async () => {
    const flow = await authFlow({ build: { admin: { adminRoles: ['support'] } } })
    const support = await flow.signedIn('support@example.com', { role: 'support' })
    const former = await flow.signedIn('former@example.com', { role: 'admin' })
    const ada = await flow.signedIn('ada@example.com')
    expect((await flow.get('/admin/list-users', { cookie: former.cookie })).status).toBe(403)
    expect((await flow.post('/admin/set-role', { userId: former.userId, role: 'support' }, { cookie: former.cookie })).status).toBe(403)
    expect((await flow.post('/admin/impersonate-user', { userId: ada.userId }, { cookie: former.cookie })).status).toBe(403)
    expect(flow.db.user!.find(user => user.id === former.userId)).toMatchObject({ role: 'admin' })
    // The administrators the app names keep all of them.
    expect((await flow.get('/admin/list-users', { cookie: support.cookie })).status).toBe(200)
    expect((await flow.post('/admin/set-role', { userId: former.userId, role: 'user' }, { cookie: support.cookie })).status).toBe(200)
    expect((await flow.post('/admin/impersonate-user', { userId: ada.userId }, { cookie: support.cookie })).status).toBe(200)
  })

  it('keeps the admin routes for an administrator named by id, and for a role the app defines itself', async () => {
    const first = await authFlow()
    const ada = await first.signedIn('ada@example.com', { role: 'admin' })
    const byId = await authFlow({ db: first.db, build: { admin: { adminRoles: [], adminUserIds: [ada.userId] } } })
    expect((await byId.get('/admin/list-users', { cookie: ada.cookie })).status).toBe(200)
    // An app's own `roles` say what each may do, an `admin` outside `adminRoles` included.
    const { ac, roles } = permissiveRoles()
    const own = await authFlow({ build: { admin: { ac, roles: { ...roles, owner: roles.admin }, adminRoles: ['owner'] } } })
    const helper = await own.signedIn('helper@example.com', { role: 'admin' })
    expect((await own.get('/admin/list-users', { cookie: helper.cookie })).status).toBe(200)
  })

  it('keeps an app\'s shorter duration, and holds a longer or missing one to the package\'s', () => {
    expect(impersonationSeconds({ impersonationSessionDuration: 600 })).toBe(600)
    expect(impersonationSeconds({ impersonationSessionDuration: 86_400 })).toBe(IMPERSONATION_TTL / 1000)
    expect(impersonationSeconds({ impersonationSessionDuration: 0 })).toBe(IMPERSONATION_TTL / 1000)
    expect(impersonationSeconds(undefined)).toBe(IMPERSONATION_TTL / 1000)
  })

  it('is refused for an administrator\'s account, even where the app\'s roles grant impersonate-admins', async () => {
    const flow = await authFlow({ build: { admin: permissiveRoles() } })
    const other = await flow.signedIn('other@example.com', { role: 'admin' })
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const response = await flow.post('/admin/impersonate-user', { userId: other.userId }, { cookie: root.cookie })
    expect(response.status).toBe(403)
    expect(await refusal(response)).toMatchObject({ code: 'forbidden', data: { reason: 'admin_target' } })
    expect(flow.db.session!.filter(session => session.impersonatedBy)).toEqual([])
    // Their own account too.
    const self = await flow.post('/admin/impersonate-user', { userId: root.userId }, { cookie: root.cookie })
    expect(await refusal(self)).toMatchObject({ code: 'forbidden', data: { reason: 'admin_target' } })
  })

  it('is refused for an account an app names as an administrator by id, or by a role of its own', async () => {
    const { ac, roles } = permissiveRoles()
    const flow = await authFlow({ build: { admin: { ac, roles: { ...roles, support: roles.admin }, adminRoles: ['admin', 'support'] } } })
    const support = await flow.signedIn('support@example.com', { role: 'support' })
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const response = await flow.post('/admin/impersonate-user', { userId: support.userId }, { cookie: root.cookie })
    expect(await refusal(response)).toMatchObject({ code: 'forbidden', data: { reason: 'admin_target' } })
    expect(administratorsOf({ adminRoles: 'admin, support', adminUserIds: ['u1'] })).toEqual({ roles: ['admin', 'support'], userIds: ['u1'] })
    expect(administratorsOf(undefined)).toEqual({ roles: ['admin'], userIds: [] })
    const named = administratorsOf({ adminUserIds: ['u1'] })
    expect(isAdministrator({ id: 'u1', role: 'user' }, named)).toBe(true)
    expect(isAdministrator({ id: 'u2', role: 'user, admin' }, named)).toBe(true)
    expect(isAdministrator({ id: 'u2', role: null }, named)).toBe(false)
  })

  it('is refused for an administrator\'s account to a role outside adminRoles that may impersonate admins', async () => {
    const { ac, roles } = permissiveRoles()
    const support = ac.newRole({ user: ['impersonate', 'impersonate-admins'] })
    const flow = await authFlow({ build: { admin: { ac, roles: { ...roles, support }, adminRoles: ['admin'] } } })
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const ada = await flow.signedIn('ada@example.com')
    const helper = await flow.signedIn('helper@example.com', { role: 'support' })
    const response = await flow.post('/admin/impersonate-user', { userId: root.userId }, { cookie: helper.cookie })
    expect(response.status).toBe(403)
    expect(await refusal(response)).toMatchObject({ code: 'forbidden', data: { reason: 'admin_target' } })
    expect(flow.db.session!.filter(session => session.impersonatedBy)).toEqual([])
    // The role still visits an account that is no administrator's.
    expect((await flow.post('/admin/impersonate-user', { userId: ada.userId }, { cookie: helper.cookie })).status).toBe(200)
  })

  it('is refused for an administrator\'s account where the app sets allowImpersonatingAdmins', async () => {
    const { ac, roles } = permissiveRoles()
    const support = ac.newRole({ user: ['impersonate'] })
    const flow = await authFlow({ build: { admin: { ac, roles: { ...roles, support }, allowImpersonatingAdmins: true } } })
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const helper = await flow.signedIn('helper@example.com', { role: 'support' })
    const response = await flow.post('/admin/impersonate-user', { userId: root.userId }, { cookie: helper.cookie })
    expect(await refusal(response)).toMatchObject({ code: 'forbidden', data: { reason: 'admin_target' } })
    expect(flow.db.session!.filter(session => session.impersonatedBy)).toEqual([])
  })

  it('is refused for an administrator an app\'s own admin plugin names', async () => {
    const { ac, roles } = permissiveRoles()
    const flow = await authFlow({ build: { authOptions: { plugins: [admin({ ac, roles: { ...roles, owner: roles.admin }, adminRoles: ['admin', 'owner'] })] } } })
    const owner = await flow.signedIn('owner@example.com', { role: 'owner' })
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const response = await flow.post('/admin/impersonate-user', { userId: owner.userId }, { cookie: root.cookie })
    expect(await refusal(response)).toMatchObject({ code: 'forbidden', data: { reason: 'admin_target' } })
  })

  it('tells a caller who is no administrator nothing about who holds the role', async () => {
    const flow = await authFlow()
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const ada = await flow.signedIn('ada@example.com')
    const response = await flow.post('/admin/impersonate-user', { userId: root.userId }, { cookie: ada.cookie })
    expect(response.status).toBe(403)
    expect((await refusal(response))?.data).not.toMatchObject({ reason: 'admin_target' })
  })

  it('reads Better Auth\'s own refusal of an administrator\'s account as admin_target', () => {
    expect(getBackendError({ error: { status: 403, code: 'YOU_CANNOT_IMPERSONATE_ADMINS', message: 'You cannot impersonate admins' } }))
      .toMatchObject({ code: 'forbidden', data: { reason: 'admin_target' } })
  })
})

describe('a ban', () => {
  it('is recorded with how long it lasts and never the reason, and so is its end', async () => {
    const trail = recorder()
    const flow = await authFlow({ runtime: { audit: trail.audit as never } })
    const ada = await flow.signedIn('ada@example.com')
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    expect((await flow.post('/admin/ban-user', { userId: ada.userId, banReason: 'Wrote to ada@example.com', banExpiresIn: 3600 }, { cookie: root.cookie })).status).toBe(200)
    expect(trail.of('admin.user_banned')).toEqual([{ type: 'admin.user_banned', actor: { userId: root.userId }, subjectId: ada.userId, data: { expiresIn: 3600 } }])
    expect(JSON.stringify(trail.of('admin.user_banned'))).not.toContain('Wrote')
    // Banning signs the account out everywhere.
    expect(flow.db.session!.filter(session => session.userId === ada.userId)).toEqual([])

    expect((await flow.post('/admin/unban-user', { userId: ada.userId }, { cookie: root.cookie })).status).toBe(200)
    expect(trail.of('admin.user_unbanned')).toEqual([{ type: 'admin.user_unbanned', actor: { userId: root.userId }, subjectId: ada.userId }])
  })

  it('tells the person by email why, until when and how to contest it, and only that the reason is withheld when it must be', async () => {
    const flow = await authFlow()
    const ada = await flow.signedIn('ada@example.com')
    const grace = await flow.signedIn('grace@example.com')
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const banned = () => flow.sent.filter(entry => entry.name === 'accountBanned').map(entry => entry.data)
    await flow.post('/admin/ban-user', { userId: ada.userId, banReason: 'You posted an address.', banExpiresIn: 3600 }, { cookie: root.cookie })
    expect(banned()).toEqual([{ email: 'ada@example.com', reason: 'You posted an address.', until: expect.any(Number), contactUrl: expect.stringMatching(/\/legal\/privacy$/) }])

    await flow.post('/admin/ban-user', { userId: grace.userId, banReason: 'Card fraud, case 12', withholdReason: true }, { cookie: root.cookie })
    expect(banned()[1]).toEqual({ email: 'grace@example.com', contactUrl: expect.any(String) })
    // The administrators still read it on the account.
    expect(flow.db.user!.find(user => user.id === grace.userId)?.banReason).toBe('Card fraud, case 12')

    // A refused ban tells nobody anything.
    await flow.post('/admin/ban-user', { userId: root.userId, banReason: 'No' }, { cookie: root.cookie })
    expect(banned()).toHaveLength(2)
  })

  it('records a ban until lifted with no end', async () => {
    const trail = recorder()
    const flow = await authFlow({ runtime: { audit: trail.audit as never } })
    const ada = await flow.signedIn('ada@example.com')
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    await flow.post('/admin/ban-user', { userId: ada.userId }, { cookie: root.cookie })
    expect(trail.of('admin.user_banned')).toEqual([expect.objectContaining({ subjectId: ada.userId, data: {} })])
  })

  it('records the end an app\'s defaultBanExpiresIn gives a ban the request left open', async () => {
    const trail = recorder()
    const flow = await authFlow({ build: { admin: { defaultBanExpiresIn: 86_400 } }, runtime: { audit: trail.audit as never } })
    const ada = await flow.signedIn('ada@example.com')
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    await flow.post('/admin/ban-user', { userId: ada.userId }, { cookie: root.cookie })
    expect(trail.of('admin.user_banned')).toEqual([expect.objectContaining({ subjectId: ada.userId, data: { expiresIn: 86_400 } })])
  })

  it('records nothing when the route refused', async () => {
    const trail = recorder()
    const flow = await authFlow({ runtime: { audit: trail.audit as never } })
    const ada = await flow.signedIn('ada@example.com')
    const grace = await flow.signedIn('grace@example.com')
    expect((await flow.post('/admin/ban-user', { userId: ada.userId }, { cookie: grace.cookie })).status).toBe(403)
    expect(trail.of('admin.user_banned')).toEqual([])
  })
})

// A sandbox is a public demo whose dev inbox anyone may read: Better Auth's
// own admin routes are a passkey-only administrator's there, as the admin
// tier and the console are (test/convex-component/sandbox-admin.test.ts).
// authFlow stubs `production`, so each test names its deployment after it.
/** Say how a session was signed in to, as the session hook records it. */
function signedInWith(flow: { db: Record<string, Array<Record<string, unknown>>> }, token: string, method: string | null) {
  for (const row of flow.db.session!.filter(session => session.token === token)) row.signInMethod = method
}

describe('Better Auth\'s admin routes where administrators use a passkey', () => {
  it('refuse an administrator who still signs in with codes, and change nothing', async () => {
    const flow = await authFlow()
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
    const ada = await flow.signedIn('ada@example.com')
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    for (const [path, body] of [
      ['/admin/impersonate-user', { userId: ada.userId }],
      ['/admin/ban-user', { userId: ada.userId }],
      ['/admin/set-role', { userId: ada.userId, role: 'admin' }],
      ['/admin/revoke-user-sessions', { userId: ada.userId }],
      ['/admin/disable-passkey-only', { userId: ada.userId }],
    ] as const) {
      const response = await flow.post(path, body, { cookie: root.cookie })
      expect(response.status, path).toBe(403)
      expect(await refusal(response), path).toMatchObject({ code: 'forbidden', data: { reason: 'passkey_only_admin' } })
    }
    expect(flow.db.session!.filter(session => session.impersonatedBy)).toEqual([])
    expect(flow.db.user!.find(user => user.id === ada.userId)).toMatchObject({ role: 'user' })
    expect(flow.db.user!.find(user => user.id === ada.userId)?.banned).toBeFalsy()
  })

  it('hold the same rule on a preview with a public dev inbox', async () => {
    const flow = await authFlow()
    vi.stubEnv('BACKEND_ENVIRONMENT', 'preview')
    vi.stubEnv('EMAIL_DEV_INBOX', '1')
    const ada = await flow.signedIn('ada@example.com')
    const root = await flow.signedIn('root@example.com', { role: 'admin', passkeyOnly: true })
    signedInWith(flow, root.token, 'email-otp')
    const refused = await flow.post('/admin/set-role', { userId: ada.userId, role: 'admin' }, { cookie: root.cookie })
    expect(await refusal(refused)).toMatchObject({ code: 'forbidden', data: { reason: 'passkey_only_admin' } })
    expect(flow.db.user!.find(user => user.id === ada.userId)).toMatchObject({ role: 'user' })
    signedInWith(flow, root.token, 'passkey')
    expect((await flow.post('/admin/set-role', { userId: ada.userId, role: 'admin' }, { cookie: root.cookie })).status).toBe(200)
  })

  it('let a passkey-only administrator in who signed in to this session with a passkey', async () => {
    const flow = await authFlow()
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
    const ada = await flow.signedIn('ada@example.com')
    const grace = await flow.signedIn('grace@example.com')
    const root = await flow.signedIn('root@example.com', { role: 'admin', passkeyOnly: true })
    signedInWith(flow, root.token, 'passkey')
    expect((await flow.post('/admin/ban-user', { userId: grace.userId }, { cookie: root.cookie })).status).toBe(200)
    const visit = await flow.post('/admin/impersonate-user', { userId: ada.userId }, { cookie: root.cookie })
    expect(visit.status).toBe(200)
    // The way out of the visit is open: it only gives power back.
    const visiting = visit.headers.getSetCookie().map(entry => entry.split(';')[0]!).filter(pair => !pair.endsWith('=')).join('; ')
    expect((await flow.post('/admin/stop-impersonating', {}, { cookie: visiting })).status).toBe(200)
  })

  it('refuse a passkey-only administrator whose session a code opened, before or after the switch', async () => {
    const flow = await authFlow()
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
    const ada = await flow.signedIn('ada@example.com')
    const root = await flow.signedIn('root@example.com', { role: 'admin', passkeyOnly: true })
    signedInWith(flow, root.token, 'email-otp')
    for (const path of ['/admin/ban-user', '/admin/impersonate-user']) {
      const response = await flow.post(path, { userId: ada.userId }, { cookie: root.cookie })
      expect(response.status, path).toBe(403)
      expect(await refusal(response), path).toMatchObject({ code: 'forbidden', data: { reason: 'passkey_only_admin' } })
    }
    // A session that names no method (made before the field) is a code's.
    signedInWith(flow, root.token, null)
    expect((await flow.post('/admin/ban-user', { userId: ada.userId }, { cookie: root.cookie })).status).toBe(403)
  })

  it('check the administrator\'s own session during a visit, and leave the way out open', async () => {
    const flow = await authFlow()
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
    const grace = await flow.signedIn('grace@example.com')
    const ada = await flow.signedIn('ada@example.com')
    const root = await flow.signedIn('root@example.com', { role: 'admin', passkeyOnly: true })
    signedInWith(flow, root.token, 'passkey')
    const visit = await flow.post('/admin/impersonate-user', { userId: ada.userId }, { cookie: root.cookie })
    expect(visit.status).toBe(200)
    const visiting = visit.headers.getSetCookie().map(entry => entry.split(';')[0]!).filter(pair => !pair.endsWith('=')).join('; ')
    // The administrator's own session was signed in with a passkey: the
    // sandbox rule passes, and the route answers for the visited account.
    const passed = await flow.post('/admin/ban-user', { userId: grace.userId }, { cookie: visiting })
    expect(await refusal(passed)).not.toMatchObject({ data: { reason: 'passkey_only_admin' } })
    // Once that session is a code's, the sandbox rule refuses the visit.
    signedInWith(flow, root.token, 'email-otp')
    const refused = await flow.post('/admin/ban-user', { userId: grace.userId }, { cookie: visiting })
    expect(await refusal(refused)).toMatchObject({ code: 'forbidden', data: { reason: 'passkey_only_admin' } })
    // Without the administrator's session cookie, no sign-in stands behind the visit.
    signedInWith(flow, root.token, 'passkey')
    const bare = visiting.split('; ').filter(pair => !pair.includes('admin_session')).join('; ')
    expect(await refusal(await flow.post('/admin/ban-user', { userId: grace.userId }, { cookie: bare }))).toMatchObject({ data: { reason: 'passkey_only_admin' } })
    // The way out stays open, whatever the administrator's session.
    signedInWith(flow, root.token, 'email-otp')
    expect((await flow.post('/admin/stop-impersonating', {}, { cookie: visiting })).status).toBe(200)
  })

  it('leave a request without a session to the route, and someone with no admin role to Better Auth\'s own check', async () => {
    const flow = await authFlow()
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
    const ada = await flow.signedIn('ada@example.com', { passkeyOnly: true })
    expect((await flow.post('/admin/ban-user', { userId: ada.userId })).status).toBe(401)
    expect((await flow.post('/admin/ban-user', { userId: ada.userId }, { cookie: ada.cookie })).status).toBe(403)
  })

  it.each(['development', 'preview', 'production', ''])('are an administrator\'s who signs in with codes on every other deployment (%s)', async (environment) => {
    const flow = await authFlow()
    vi.stubEnv('BACKEND_ENVIRONMENT', environment)
    const ada = await flow.signedIn('ada@example.com')
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    expect((await flow.post('/admin/ban-user', { userId: ada.userId }, { cookie: root.cookie })).status).toBe(200)
  })
})

describe('an account\'s sessions, as an administrator reads them', () => {
  it('answers no token, and a handle that signs nobody in', async () => {
    const flow = await authFlow()
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const other = await flow.signedIn('other@example.com', { role: 'admin' })
    const response = await flow.post('/admin/list-user-sessions', { userId: other.userId }, { cookie: root.cookie })
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain(other.token)
    const [session] = (JSON.parse(text) as { sessions: Array<{ token: string, userId: string }> }).sessions
    expect(session!.userId).toBe(other.userId)
    expect(await (await flow.get('/get-session', { bearer: session!.token })).json()).toBeNull()
  })

  it('ends the session a handle names, and no other', async () => {
    const flow = await authFlow()
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const laptop = await flow.signedIn('ada@example.com')
    const { sessions } = await (await flow.post('/admin/list-user-sessions', { userId: laptop.userId }, { cookie: root.cookie })).json() as { sessions: Array<{ token: string }> }
    expect((await flow.post('/admin/revoke-user-session', { sessionToken: sessions[0]!.token }, { cookie: root.cookie })).status).toBe(200)
    expect(flow.db.session!.map(session => session.token)).toEqual([root.token])
    // A handle whose session is gone ends nothing.
    expect((await flow.post('/admin/revoke-user-session', { sessionToken: sessions[0]!.token }, { cookie: root.cookie })).status).toBe(200)
    expect(flow.db.session!.map(session => session.token)).toEqual([root.token])
  })
})

describe('the account fields an administrator may write', () => {
  it.each([
    ['passkeyOnly', { passkeyOnly: true }],
    ['recoveryCodeHash', { recoveryCodeHash: 'chosen-by-the-caller' }],
    ['recoveryCodeHash', { name: 'Ada', recoveryCodeHash: null }],
    ['twoFactorEnabled', { twoFactorEnabled: false }],
  ])('refuses %s, which only its plugin\'s routes write', async (field, data) => {
    const flow = await authFlow()
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const other = await flow.signedIn('other@example.com', { role: 'admin' })
    const before = { ...flow.db.user!.find(user => user.id === other.userId) }
    expect(await refusal(await flow.post('/admin/update-user', { userId: other.userId, data }, { cookie: root.cookie }))).toMatchObject({ code: 'invalid_input', data: { field } })
    expect(flow.db.user!.find(user => user.id === other.userId)).toEqual(before)
    expect(await refusal(await flow.post('/admin/create-user', { email: 'new@example.com', name: 'New', data }, { cookie: root.cookie }))).toMatchObject({ code: 'invalid_input', data: { field } })
  })

  it.each([
    ['its email address', '/admin/update-user', { data: { email: 'mine@example.com' } }],
    ['that its address is confirmed', '/admin/update-user', { data: { name: 'Other', emailVerified: true } }],
    ['its phone number', '/admin/update-user', { data: { phoneNumber: '+15550100' } }],
    ['its password', '/admin/set-user-password', { newPassword: 'x'.repeat(16) }],
  ])('leaves how another administrator signs in theirs: %s', async (_, path, body) => {
    const flow = await authFlow()
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const other = await flow.signedIn('other@example.com', { role: 'admin' })
    const before = structuredClone(flow.db)
    for (const userId of [other.userId, [other.userId]]) {
      expect(await refusal(await flow.post(path, { userId, ...body }, { cookie: root.cookie }))).toMatchObject({ code: 'forbidden', data: { reason: 'admin_target' } })
    }
    expect(flow.db.user).toEqual(before.user)
    expect(flow.db.account).toEqual(before.account)
  })

  it('still writes another administrator\'s name, and an administrator\'s own address', async () => {
    const flow = await authFlow()
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const other = await flow.signedIn('other@example.com', { role: 'admin' })
    expect((await flow.post('/admin/update-user', { userId: other.userId, data: { name: 'Grace' } }, { cookie: root.cookie })).status).toBe(200)
    expect((await flow.post('/admin/update-user', { userId: root.userId, data: { email: 'root@example.org' } }, { cookie: root.cookie })).status).toBe(200)
    expect(flow.db.user!.map(user => [user.name, user.email])).toEqual([[expect.any(String), 'root@example.org'], ['Grace', 'other@example.com']])
  })

  it('tells the old address when an administrator changes it, and nobody when it stays', async () => {
    const flow = await authFlow()
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const ada = await flow.signedIn('ada@example.com')
    const told = () => flow.sent.filter(entry => entry.name === 'emailChanged').map(entry => entry.data)
    for (const data of [{ name: 'Ada L.' }, { email: 'Ada@example.com' }, { email: 'root@example.com' }]) await flow.post('/admin/update-user', { userId: ada.userId, data }, { cookie: root.cookie })
    expect(told()).toEqual([])
    expect((await flow.post('/admin/update-user', { userId: ada.userId, data: { email: 'Ada@example.org' } }, { cookie: root.cookie })).status).toBe(200)
    expect(told()).toEqual([{ email: 'ada@example.com', newEmail: 'ada@example.org' }])
  })

  it('still writes a name, a ban and a role', async () => {
    const flow = await authFlow()
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const ada = await flow.signedIn('ada@example.com')
    expect((await flow.post('/admin/update-user', { userId: ada.userId, data: { name: 'Ada L.', role: 'admin', banned: false } }, { cookie: root.cookie })).status).toBe(200)
    expect(flow.db.user!.find(user => user.id === ada.userId)).toMatchObject({ name: 'Ada L.', role: 'admin', banned: false })
  })
})
