import { describe, expect, it, vi } from 'vitest'
import { type AuthorizationCtx, createAuthorization, defineSetUserRole } from '../../src/convex/core/authorization'
import { getBackendError } from '#hub/errors'
import { packagedBuilders } from '../../src/convex/core/packaged'

const component = { backend: { adapter: { findOne: {} as never, updateOne: {} as never }, audit: { record: {} as never } } }

type Identity = Record<string, unknown> | null

/** A caller whose account and session are live unless a row says otherwise. */
function fakeCtx(identity: Identity, rowsByModel: Record<string, unknown> = {}): AuthorizationCtx {
  if (!('user' in rowsByModel)) rowsByModel.user = { role: 'user' }
  if (!('session' in rowsByModel)) rowsByModel.session = { userId: 'user-1' }
  return {
    auth: { getUserIdentity: vi.fn(async () => identity) },
    runQuery: vi.fn(async (_reference: unknown, args: { model: string }) => rowsByModel[args.model] ?? null),
  } as unknown as AuthorizationCtx
}

/** The models the checks read, in order. */
const readsOf = (ctx: AuthorizationCtx) => vi.mocked(ctx.runQuery).mock.calls.map(([, args]) => (args as { model: string }).model)

const signedIn = {
  subject: 'user-1',
  email: 'ada@example.com',
  name: 'Ada',
  role: 'admin',
  activeOrganizationId: 'org-1',
  sessionId: 'session-1',
}

describe('getUser', () => {
  const authorization = createAuthorization(component)

  it('returns null when signed out', async () => {
    expect(await authorization.getUser(fakeCtx(null))).toBeNull()
  })

  it('maps identity claims, defaulting the role to "user"', async () => {
    const user = await authorization.getUser(fakeCtx({ subject: 'user-2', email: 'g@x.co', name: 'G' }))
    expect(user).toMatchObject({ id: 'user-2', email: 'g@x.co', name: 'G', role: 'user', banned: false, activeWorkspaceId: null })
  })

  it('surfaces role, ban state, and the active workspace', async () => {
    const user = await authorization.getUser(fakeCtx({ ...signedIn, banned: true }))
    expect(user).toMatchObject({ role: 'admin', banned: true, activeWorkspaceId: 'org-1' })
  })
})

describe('requireUser', () => {
  const authorization = createAuthorization(component)

  it('throws Unauthenticated when signed out', async () => {
    await expect(authorization.requireUser(fakeCtx(null))).rejects.toThrow(/Unauthenticated/)
  })

  it('rejects banned users', async () => {
    await expect(authorization.requireUser(fakeCtx({ ...signedIn, banned: true }))).rejects.toThrow(/banned/)
  })

  it('returns the user otherwise', async () => {
    expect((await authorization.requireUser(fakeCtx(signedIn))).id).toBe('user-1')
  })

  it('refuses an impersonated session where the rule says, and lets it through otherwise', async () => {
    const impersonated = fakeCtx({ ...signedIn, impersonatedBy: 'admin-2' })
    const refusal = (promise: Promise<unknown>) => promise.catch((error: unknown) => getBackendError(error))

    expect(await refusal(authorization.requireUser(impersonated, { impersonation: 'refused' }))).toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
    expect(await refusal(authorization.requireRole(impersonated, 'admin', { impersonation: 'refused' }))).toMatchObject({ data: { reason: 'impersonating' } })
    expect(await authorization.requireUser(impersonated)).toMatchObject({ impersonatedBy: 'admin-2' })
  })

  it('refuses an impersonated session on any rule but an explicit allowed: a misspelt rule fails closed', async () => {
    const impersonated = fakeCtx({ ...signedIn, impersonatedBy: 'admin-2' })
    await expect(authorization.requireUser(impersonated, { impersonation: 'nope' } as never)).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'impersonating' } })
    expect(await authorization.requireUser(impersonated, { impersonation: 'allowed' })).toMatchObject({ impersonatedBy: 'admin-2' })
  })

  it('reads the account fresh when asked: a ban or a deletion since the token lands at once', async () => {
    await expect(authorization.requireUser(fakeCtx(signedIn, { user: { role: 'admin', banned: true } }), { fresh: true })).rejects.toThrow(/banned/)
    await expect(authorization.requireUser(fakeCtx(signedIn, { user: null }), { fresh: true })).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    await expect(authorization.requireMember(fakeCtx(signedIn, { member: { role: 'owner' }, user: { banned: true } }), { fresh: true })).rejects.toThrow(/banned/)
    // So does the session's end, and a token of someone else's session or of none is no caller's.
    for (const session of [null, { userId: 'user-2' }]) {
      await expect(authorization.requireUser(fakeCtx(signedIn, { session }), { fresh: true })).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
      await expect(authorization.requireMember(fakeCtx(signedIn, { session, member: { role: 'owner' } }))).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    }
    await expect(authorization.requireUser(fakeCtx({ ...signedIn, sessionId: undefined }), { fresh: true })).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    // The token's claims, without it.
    expect(await authorization.requireUser(fakeCtx(signedIn, { user: null }))).toMatchObject({ id: 'user-1' })
  })
})

describe('requireRole', () => {
  const authorization = createAuthorization(component)

  it('passes on a claims role match (no db read)', async () => {
    const ctx = fakeCtx(signedIn)
    await authorization.requireRole(ctx, 'admin')
    expect(ctx.runQuery).not.toHaveBeenCalled()
  })

  it('throws on a role mismatch', async () => {
    await expect(authorization.requireRole(fakeCtx({ ...signedIn, role: 'user' }), 'admin')).rejects.toThrow(/role/)
  })

  it('accepts any of several roles and comma-separated user roles', async () => {
    await authorization.requireRole(fakeCtx({ ...signedIn, role: 'support,editor' }), ['admin', 'editor'])
  })

  it('re-reads the user document with fresh: true', async () => {
    // Claims say admin, the database says demoted.
    const ctx = fakeCtx(signedIn, { user: { role: 'user' } })
    await expect(authorization.requireRole(ctx, 'admin', { fresh: true })).rejects.toThrow(/role/)
    expect(readsOf(ctx)).toEqual(['user', 'session'])
  })

  it('fresh check rejects a freshly banned user', async () => {
    const ctx = fakeCtx(signedIn, { user: { role: 'admin', banned: true } })
    await expect(authorization.requireRole(ctx, 'admin', { fresh: true })).rejects.toThrow(/banned/)
  })
})

describe('requireWorkspace / requireMember', () => {
  const authorization = createAuthorization(component)

  it('returns the active workspace, read fresh: a removed member is refused whatever the token says', async () => {
    const { workspace } = await authorization.requireWorkspace(fakeCtx(signedIn, { member: { role: 'member' }, organization: { slug: 'acme', name: 'Acme' } }))
    expect(workspace).toStrictEqual({ id: 'org-1', slug: 'acme', name: 'Acme', role: 'member', permissions: [] })
    const removed = fakeCtx(signedIn, {})
    await expect(authorization.requireWorkspace(removed)).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'not_member' } })
    expect(removed.runQuery).toHaveBeenCalledWith(expect.anything(), { model: 'member', where: [{ field: 'organizationId', value: 'org-1' }, { field: 'userId', value: 'user-1' }] })
  })

  it('throws without an active workspace', async () => {
    await expect(authorization.requireWorkspace(fakeCtx({ ...signedIn, activeOrganizationId: undefined })))
      .rejects.toMatchObject({ data: { code: 'no_workspace' } })
  })

  it('requireMember reads the account and the member row fresh', async () => {
    const ctx = fakeCtx(signedIn, { member: { role: 'owner' } })
    const member = await authorization.requireMember(ctx)
    expect(member).toMatchObject({ workspaceId: 'org-1', role: 'owner' })
    expect(readsOf(ctx)).toEqual(['user', 'session', 'member'])
    await expect(authorization.requireMember(fakeCtx(signedIn, { member: { role: 'owner' }, user: { banned: true } }))).rejects.toThrow(/banned/)
  })

  it('shares its reads with every other check of the same call', async () => {
    const ctx = fakeCtx(signedIn, { member: { role: 'owner' }, organization: { slug: 'acme', name: 'Acme' } })
    await authorization.requireWorkspace(ctx)
    await createAuthorization(component).requireWorkspace(ctx)
    expect(readsOf(ctx)).toEqual(['user', 'session', 'member', 'organization'])
  })

  it('reads once per call, and again with reread', async () => {
    const rows: Record<string, unknown> = { member: { role: 'owner' } }
    const ctx = fakeCtx(signedIn, rows)
    await authorization.requireMember(ctx)
    // The call removes the member, then checks again.
    delete rows.member
    expect(await authorization.requireMember(ctx)).toMatchObject({ role: 'owner' })
    expect(readsOf(ctx)).toEqual(['user', 'session', 'member'])
    await expect(authorization.requireMember(ctx, { reread: true })).rejects.toThrow(/not a member/)
    expect(readsOf(ctx)).toEqual(['user', 'session', 'member', 'member'])
  })

  it('requireMember rejects non-members, and a role without the permission', async () => {
    await expect(authorization.requireMember(fakeCtx(signedIn, {}))).rejects.toThrow(/not a member/)
    await expect(authorization.requireMember(fakeCtx(signedIn, { member: { role: 'member' } }), { permission: 'billing:manage' }))
      .rejects.toMatchObject({ data: { code: 'forbidden', reason: 'permission' } })
  })
})

describe('setUserRole', () => {
  const handlerOf = (registered: unknown) => (registered as { _handler: (ctx: unknown, args: { email: string, role: string }) => Promise<null> })._handler

  it('registers an internal mutation that updates the role by email', async () => {
    const setUserRole = defineSetUserRole(component, packagedBuilders({ components: component as never }))
    expect(setUserRole.isInternal).toBe(true)
    const definition = { handler: handlerOf(setUserRole) }
    const runQuery = vi.fn(async () => ({ _id: 'user-1' }))
    const runMutation = vi.fn(async () => null)
    await definition.handler({ runQuery, runMutation }, { email: 'ada@example.com', role: 'admin' })
    expect(runMutation).toHaveBeenCalledWith(expect.anything(), {
      input: { model: 'user', update: { role: 'admin' }, where: [{ field: 'email', value: 'ada@example.com' }] },
    })
  })

  it('throws when no user matches the email', async () => {
    const definition = { handler: handlerOf(defineSetUserRole(component, packagedBuilders({ components: component as never }))) }
    const runQuery = vi.fn(async () => null)
    await expect(definition.handler({ runQuery, runMutation: vi.fn() }, { email: 'x@x.co', role: 'admin' }))
      .rejects.toThrow(/No user/)
  })
})

describe('requireRecentSignIn', () => {
  const authorization = createAuthorization(component)
  const now = Date.now()
  const session = signedIn
  const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))

  it('passes a sign-in from the last ten minutes, and surfaces when it was', async () => {
    const user = await authorization.requireRecentSignIn(fakeCtx({ ...session, authTime: now - 9 * 60_000 }))
    expect(user).toMatchObject({ id: 'user-1', authTime: now - 9 * 60_000 })
  })

  it('refuses an older one, or one inside a shorter window it was given, as reauthentication_required', async () => {
    expect(await refusal(authorization.requireRecentSignIn(fakeCtx({ ...session, authTime: now - 11 * 60_000 })))).toMatchObject({ code: 'reauthentication_required' })
    expect(await refusal(authorization.requireRecentSignIn(fakeCtx({ ...session, authTime: now - 2 * 60_000 }), { within: 60_000 }))).toMatchObject({ code: 'reauthentication_required' })
    expect(await authorization.requireRecentSignIn(fakeCtx({ ...session, authTime: now - 2 * 60_000 }), { within: 300_000 })).toMatchObject({ id: 'user-1' })
  })

  it('fails closed: no session, no sign-in time, an administrator\'s visit', async () => {
    const { sessionId: _sessionId, ...noSession } = { ...session, authTime: now }
    expect(await refusal(authorization.requireRecentSignIn(fakeCtx(noSession)))).toMatchObject({ code: 'reauthentication_required' })
    expect(await refusal(authorization.requireRecentSignIn(fakeCtx(session)))).toMatchObject({ code: 'reauthentication_required' })
    expect(await refusal(authorization.requireRecentSignIn(fakeCtx({ ...session, authTime: now, impersonatedBy: 'admin-2' })))).toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
    expect(await refusal(authorization.requireRecentSignIn(fakeCtx(null)))).toMatchObject({ code: 'unauthenticated' })
  })

  it('reads the account fresh when asked, so one banned since the sign-in is refused', async () => {
    const recent = { ...session, authTime: now }
    expect(await refusal(authorization.requireRecentSignIn(fakeCtx(recent, { user: { role: 'admin', banned: true } }), { fresh: true }))).toMatchObject({ code: 'forbidden', data: { reason: 'banned' } })
  })

  it('takes a window of seconds above zero', async () => {
    await expect(authorization.requireRecentSignIn(fakeCtx({ ...session, authTime: now }), { within: 0 })).rejects.toThrow(TypeError)
  })

  it('is never a query\'s, which is not rerun as time passes: from one it throws, as a recentSignIn rule does', async () => {
    const recent = { ...session, authTime: now }
    // A query's ctx reads the database and can write nothing.
    const inQuery = { ...fakeCtx(recent), db: { get: vi.fn(), query: vi.fn() } }
    await expect(authorization.requireRecentSignIn(inQuery)).rejects.toThrow(TypeError)
    await expect(authorization.requireUser(inQuery, { recentSignIn: 600 })).rejects.toThrow(TypeError)
    await expect(authorization.requireRole(inQuery, 'admin', { recentSignIn: 600 })).rejects.toThrow(TypeError)
    // Without one, a query checks as it always did; a mutation's ctx asks.
    expect(await authorization.requireUser(inQuery)).toMatchObject({ id: 'user-1' })
    const inMutation = { ...fakeCtx(recent), db: { get: vi.fn(), insert: vi.fn() } }
    expect(await authorization.requireRecentSignIn(inMutation)).toMatchObject({ id: 'user-1' })
  })
})

describe('the package\'s builder', () => {
  const handlerOf = (registered: unknown) => (registered as { _handler: (ctx: unknown, args: Record<string, never>) => Promise<unknown> })._handler
  const define = (fn: ReturnType<typeof packagedBuilders>, kind: 'query' | 'mutation' | 'action', policy: Record<string, unknown>) =>
    (fn[kind] as (name: string, definition: unknown) => unknown)('aFunction', { policy, args: {}, returns: {} as never, handler: async () => 'done' })

  it('refuses an entity policy it cannot check: without billing\'s check, or on any access but user', () => {
    expect(() => define(packagedBuilders({ components: component as never }), 'query', { access: 'user', entity: 'read' })).toThrow(/entity policy needs billing/)
    const fn = packagedBuilders({ components: component as never, requireEntity: vi.fn() })
    expect(() => define(fn, 'query', { access: 'member', entity: 'read' })).toThrow(/on a 'user' policy/)
    expect(() => define(fn, 'query', { access: 'user', entity: 'own' })).toThrow(/'read' or 'manage'/)
    expect(() => define(fn, 'mutation', { access: 'user', entity: 'manage' })).not.toThrow()
  })

  it('checks the billing entity an entity policy names, refusing a visit where the policy is sensitive', async () => {
    const requireEntity = vi.fn(async () => ({ kind: 'workspace', id: 'org-1', email: '' }))
    const fn = packagedBuilders({ components: component as never, requireEntity })
    const ctx = fakeCtx(signedIn, { user: { role: 'user' } })
    expect(await handlerOf(define(fn, 'query', { access: 'user', entity: 'read' }))(ctx, {})).toBe('done')
    expect(requireEntity).toHaveBeenLastCalledWith(ctx, { access: 'member' })
    expect(await handlerOf(define(fn, 'mutation', { access: 'user', entity: 'manage', sensitive: true }))(ctx, {})).toBe('done')
    expect(requireEntity).toHaveBeenLastCalledWith(ctx, { access: 'manage', impersonation: 'refused' })
    // The entity's check stands for the user's: the user table is not read again.
    expect(ctx.runQuery).not.toHaveBeenCalled()
  })

  it('answers a read the entity check refuses with null where its validator takes it, and throws from a write', async () => {
    const { ConvexError } = await import('convex/values')
    const requireEntity = vi.fn(async () => {
      throw new ConvexError({ code: 'forbidden', reason: 'not_billing_manager' })
    })
    const fn = packagedBuilders({ components: component as never, requireEntity })
    const ctx = fakeCtx(signedIn)
    const nullable = (fn.query as (name: string, definition: unknown) => unknown)('aRead', { policy: { access: 'user', entity: 'manage' }, args: {}, returns: { kind: 'union', members: [{ kind: 'null' }] }, handler: async () => 'done' })
    expect(await handlerOf(nullable)(ctx, {})).toBeNull()
    await expect(handlerOf(define(fn, 'mutation', { access: 'user', entity: 'manage' }))(ctx, {})).rejects.toMatchObject({ data: { code: 'forbidden' } })
  })

  it('asks for a recent sign-in after the entity check, from the token\'s claims', async () => {
    const fn = packagedBuilders({ components: component as never, requireEntity: vi.fn(async () => ({ kind: 'workspace', id: 'org-1', email: '' })) })
    const stale = { ...signedIn, sessionId: 'session-1', authTime: Date.now() - 60 * 60 * 1000 }
    const error = await handlerOf(define(fn, 'mutation', { access: 'user', entity: 'manage', recentSignIn: true }))(fakeCtx(stale), {}).catch((error_: unknown) => error_)
    expect(getBackendError(error)?.code).toBe('reauthentication_required')
  })

  it('spends the write limit on a user\'s or a member\'s write, keyed by the caller, and none on a read', async () => {
    const limit = vi.fn(async () => ({ ok: true }))
    const fn = packagedBuilders({ components: component as never, rateLimiter: { limit } as never })
    const ctx = fakeCtx(signedIn, { user: { role: 'user' } })
    expect(await handlerOf(define(fn, 'mutation', { access: 'user' }))(ctx, {})).toBe('done')
    expect(limit).toHaveBeenCalledWith(ctx, 'write', { key: 'user-1', throws: true })
    limit.mockClear()
    await handlerOf(define(fn, 'query', { access: 'user' }))(ctx, {})
    await handlerOf(define(fn, 'mutation', { access: 'public' }))(ctx, {})
    expect(limit).not.toHaveBeenCalled()
  })

  it('spends nothing on a write that says limit: false, the account\'s defence', async () => {
    const limit = vi.fn(async () => {
      throw new Error('write drained')
    })
    const fn = packagedBuilders({ components: component as never, rateLimiter: { limit } as never })
    const ctx = fakeCtx(signedIn, { user: { role: 'user' } })
    const defence = (fn.mutation as (name: string, definition: unknown) => unknown)('aDefence', { policy: { access: 'user' }, limit: false, args: {}, returns: {} as never, handler: async () => 'done' })
    expect(await handlerOf(defence)(ctx, {})).toBe('done')
    expect(limit).not.toHaveBeenCalled()
    await expect(handlerOf(define(fn, 'mutation', { access: 'user' }))(ctx, {})).rejects.toThrow('write drained')
  })

  it('checks the caller before it spends, so a refused caller spends nothing', async () => {
    const limit = vi.fn(async () => ({ ok: true }))
    const fn = packagedBuilders({ components: component as never, rateLimiter: { limit } as never })
    await expect(handlerOf(define(fn, 'mutation', { access: 'user' }))(fakeCtx(null), {})).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    expect(limit).not.toHaveBeenCalled()
  })
})
