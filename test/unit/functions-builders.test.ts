import { describe, expect, it, vi } from 'vitest'
import { createFunctions } from '#hub/functions'
import { backendError, getBackendError } from '#hub/errors'

const component = { backend: { adapter: { findOne: {} as never, updateOne: {} as never }, audit: { record: {} as never } } }
const components = component

/** Fake `_generated/server` builders: capture the composed definition. */
function fakeBuilders() {
  const builder = vi.fn((definition: { handler: (ctx: unknown, args: unknown) => unknown }) => definition)
  return { query: builder as never, mutation: builder as never, action: builder as never }
}

/** A caller whose account and session are live unless a row says otherwise. */
function ctxWith(claims: Record<string, unknown> | null, rowsByModel: Record<string, unknown> = {}) {
  const rows: Record<string, unknown> = { user: { role: 'user' }, session: { userId: claims?.subject }, ...rowsByModel }
  return {
    auth: { getUserIdentity: vi.fn(async () => claims) },
    runQuery: vi.fn(async (_reference: unknown, args: { model: string }) => rows[args.model] ?? null),
  }
}

const claims = { subject: 'user-1', email: 'a@b.co', name: 'Ada', role: 'admin', activeOrganizationId: 'org-1', sessionId: 'session-1' }

/** Define a function through a tier builder and invoke its composed handler. */
async function invoke(
  tierBuilder: { query: unknown },
  kind: 'query' | 'mutation' | 'action',
  ctx: unknown,
  handler: (ctx: never, args: never) => unknown,
  extra: { recentSignIn?: boolean | number, sensitive?: unknown, permission?: unknown, feature?: unknown, limit?: unknown, impersonation?: string } = {},
): Promise<unknown> {
  const define = (tierBuilder as Record<string, (definition: unknown) => { handler: (ctx: unknown, args: unknown) => unknown }>)[kind]!
  const defined = define({ args: {}, handler, ...extra })
  return defined.handler(ctx, {})
}

describe('createFunctions tiers', () => {
  it('authed injects ctx.user and rejects signed-out callers', async () => {
    const { authed } = createFunctions(fakeBuilders(), { components })

    const seen = await invoke(authed, 'query', ctxWith(claims), ctx => (ctx as { user: { id: string } }).user.id)
    expect(seen).toBe('user-1')

    await expect(invoke(authed, 'query', ctxWith(null), () => 'unreachable')).rejects.toThrow(/Unauthenticated/)
  })

  it('workspace injects ctx.workspace from a fresh membership read', async () => {
    const { workspace } = createFunctions(fakeBuilders(), { components })
    const ctx = ctxWith(claims, { member: { role: 'owner' }, organization: { slug: 'acme', name: 'Acme' } })

    const seen = await invoke(workspace, 'query', ctx, c =>
      (c as { workspace: { id: string, role: string } }).workspace)
    expect(seen).toStrictEqual({ id: 'org-1', slug: 'acme', name: 'Acme', role: 'owner', permissions: ['billing:manage', 'members:manage', 'roles:manage', 'api-keys:manage', 'webhooks:manage', 'workspace:manage', 'workspace:activity', 'workspace:transfer'] })
    // The account, the session, the membership and the workspace.
    expect(ctx.runQuery).toHaveBeenCalledTimes(4)

    await expect(invoke(workspace, 'query', ctxWith(claims, {}), () => 'unreachable')).rejects.toThrow(/not a member/)
    // A membership of a workspace deleted since is no membership.
    await expect(invoke(workspace, 'query', ctxWith(claims, { member: { role: 'owner' } }), () => 'unreachable')).rejects.toThrow(/not a member/)
  })

  it('admin honors adminRoles; a member function narrows to who holds its permission', async () => {
    const { admin, workspace } = createFunctions(fakeBuilders(), { components, administrators: { roles: ['owner'], userIds: [] } })

    await expect(invoke(admin, 'query', ctxWith(claims, { user: { role: 'admin' } }), () => 'x')).rejects.toThrow(/role/)
    await invoke(admin, 'query', ctxWith({ ...claims, role: 'owner' }, { user: { role: 'owner' } }), () => 'ok')

    const workspaceRows = (role: string) => ({ member: { role }, organization: { slug: 'acme', name: 'Acme' } })
    expect(await invoke(workspace, 'query', ctxWith(claims, workspaceRows('admin')), () => 'ok', { permission: 'members:manage' })).toBe('ok')
    await expect(invoke(workspace, 'query', ctxWith(claims, workspaceRows('member')), () => 'x', { permission: 'members:manage' })).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'permission' } })
  })

  it('admin lets in an account adminUserIds names, whatever its role, and nobody else on that ground', async () => {
    const { admin } = createFunctions(fakeBuilders(), { components, administrators: { roles: ['admin'], userIds: ['user-1'] } })
    const plain = { ...claims, role: 'user' }
    expect(await invoke(admin, 'query', ctxWith(plain, { user: { role: 'user' } }), () => 'ok')).toBe('ok')
    await expect(invoke(admin, 'query', ctxWith({ ...plain, subject: 'user-2' }, { user: { role: 'user' } }), () => 'x')).rejects.toThrow(/role/)
  })

  it('admin reads the role fresh: a demoted admin is refused, a promoted one admitted', async () => {
    const { admin } = createFunctions(fakeBuilders(), { components })
    const demoted = ctxWith(claims, { user: { role: 'user' } })

    await expect(invoke(admin, 'query', demoted, () => 'x')).rejects.toThrow(/role/)
    expect(demoted.runQuery).toHaveBeenCalledWith(expect.anything(), { model: 'user', where: [{ field: '_id', value: 'user-1' }] })
    expect(await invoke(admin, 'query', ctxWith({ ...claims, role: 'user' }, { user: { role: 'admin' } }), () => 'ok')).toBe('ok')
  })

  it('admin refuses an impersonated session, in every kind', async () => {
    const { admin } = createFunctions(fakeBuilders(), { components })
    const fresh = { user: { role: 'admin' } }
    const impersonated = { ...claims, impersonatedBy: 'admin-2' }
    for (const kind of ['mutation', 'action'] as const) {
      const refusal = await invoke(admin, kind, ctxWith(impersonated, fresh), () => 'x').catch((error: unknown) => error)
      expect(getBackendError(refusal)).toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
    }
    const read = await invoke(admin, 'query', ctxWith(impersonated, fresh), () => 'read').catch((error: unknown) => error)
    expect(getBackendError(read)).toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
  })

  describe('a recent sign-in', () => {
    const now = Date.now()
    const recent = { ...claims, sessionId: 'session-1', authTime: now - 60_000 }
    const old = { ...claims, sessionId: 'session-1', authTime: now - 11 * 60_000 }
    const rows = { user: { role: 'admin' }, member: { role: 'owner' }, organization: { slug: 'acme', name: 'Acme' } }
    const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))

    it('is what an admin write takes by default, and a read never', async () => {
      const { admin } = createFunctions(fakeBuilders(), { components })
      for (const kind of ['mutation', 'action'] as const) {
        expect(await invoke(admin, kind, ctxWith(recent, rows), () => 'ran'), kind).toBe('ran')
        expect(await refusal(invoke(admin, kind, ctxWith(old, rows), () => 'x')), kind).toMatchObject({ code: 'reauthentication_required' })
        // A token from before the claim existed names no sign-in time: refused, fail closed.
        expect(await refusal(invoke(admin, kind, ctxWith({ ...claims, sessionId: 'session-1' }, rows), () => 'x')), kind).toMatchObject({ code: 'reauthentication_required' })
        expect(await invoke(admin, kind, ctxWith(old, rows), () => 'routine', { recentSignIn: false }), kind).toBe('routine')
      }
      expect(await invoke(admin, 'query', ctxWith(old, rows), () => 'read')).toBe('read')
    })

    it('is what any tier\'s function takes when it says so, in its own window', async () => {
      const { authed, workspace } = createFunctions(fakeBuilders(), { components })
      for (const tier of [authed, workspace]) {
        expect(await invoke(tier, 'mutation', ctxWith(old, rows), () => 'ran'), 'nothing said').toBe('ran')
        expect(await refusal(invoke(tier, 'mutation', ctxWith(old, rows), () => 'x', { recentSignIn: true }))).toMatchObject({ code: 'reauthentication_required' })
        expect(await invoke(tier, 'mutation', ctxWith(recent, rows), () => 'ran', { recentSignIn: true })).toBe('ran')
        // Thirty seconds, in milliseconds: a sign-in a minute old is too old.
        expect(await refusal(invoke(tier, 'mutation', ctxWith(recent, rows), () => 'x', { recentSignIn: 30_000 }))).toMatchObject({ code: 'reauthentication_required' })
      }
    })

    it('never passes an administrator acting as the account, or a token with no session', async () => {
      const { authed } = createFunctions(fakeBuilders(), { components })
      const visit = { ...recent, impersonatedBy: 'admin-2' }
      expect(await refusal(invoke(authed, 'mutation', ctxWith(visit, rows), () => 'x', { recentSignIn: true }))).toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
      const { sessionId: _sessionId, ...sessionless } = recent
      expect(await refusal(invoke(authed, 'mutation', ctxWith(sessionless, rows), () => 'x', { recentSignIn: true }))).toMatchObject({ code: 'unauthenticated' })
    })

    it('is asked last: someone who may not act at all is told so, never asked to sign in again first', async () => {
      const { admin, workspace } = createFunctions(fakeBuilders(), { components })
      const plain = { ...old, role: 'user' }
      expect(await refusal(invoke(admin, 'mutation', ctxWith(plain, { user: { role: 'user' } }), () => 'x'))).toMatchObject({ code: 'forbidden', data: { reason: 'role' } })
      expect(await refusal(invoke(workspace, 'mutation', ctxWith(old, { user: { role: 'admin' } }), () => 'x', { recentSignIn: true }))).toMatchObject({ code: 'forbidden', data: { reason: 'not_member' } })
    })

    it('refuses a window that is no number of seconds, when the function is defined', () => {
      const { authed } = createFunctions(fakeBuilders(), { components })
      const define = authed.mutation as unknown as (definition: unknown) => unknown
      expect(() => define({ args: {}, recentSignIn: 0, handler: () => null })).toThrow(TypeError)
    })

    it('is never a query\'s, which is not rerun as time passes: defining one that asks throws', async () => {
      const { authed, admin } = createFunctions(fakeBuilders(), { components })
      for (const tier of [authed, admin]) {
        const define = tier.query as unknown as (definition: unknown) => unknown
        expect(() => define({ args: {}, recentSignIn: true, handler: () => null })).toThrow(TypeError)
        expect(() => define({ args: {}, recentSignIn: 60, handler: () => null })).toThrow(TypeError)
      }
      // `false` asks nothing, of a query as of a write.
      expect(await invoke(authed, 'query', ctxWith(old, rows), () => 'read', { recentSignIn: false })).toBe('read')
    })
  })

  it('reads the account fresh on every write and every member read, so a ban lands at once; a user read uses the token\'s claims', async () => {
    const { authed, workspace } = createFunctions(fakeBuilders(), { components })
    const banned = { user: { role: 'admin,editor', banned: true }, member: { role: 'owner' }, organization: { slug: 'acme', name: 'Acme' } }
    for (const tier of [authed, workspace]) {
      for (const kind of ['mutation', 'action'] as const) {
        await expect(invoke(tier, kind, ctxWith({ ...claims, role: 'admin,editor' }, banned), () => 'x'), kind).rejects.toThrow(/banned/)
      }
    }
    await expect(invoke(workspace, 'query', ctxWith({ ...claims, role: 'admin,editor' }, banned), () => 'x')).rejects.toThrow(/banned/)
    expect(await invoke(authed, 'query', ctxWith({ ...claims, role: 'admin,editor' }, banned), () => 'read')).toBe('read')
  })

  it('reads the session beside the account, so one ended since the token is refused at once; a user read uses the token\'s claims', async () => {
    const { authed, workspace, admin } = createFunctions(fakeBuilders(), { components })
    const ended = { user: { role: 'admin' }, session: null, member: { role: 'owner' }, organization: { slug: 'acme', name: 'Acme' } }
    const signedIn = { ...claims, authTime: Date.now() }
    for (const [tier, kinds] of [[authed, ['mutation', 'action']], [workspace, ['query', 'mutation', 'action']], [admin, ['query', 'mutation', 'action']]] as const) {
      for (const kind of kinds) await expect(invoke(tier, kind, ctxWith(signedIn, ended), () => 'x'), kind).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    }
    expect(await invoke(authed, 'query', ctxWith(signedIn, ended), () => 'read')).toBe('read')
  })

  it('consumes the tier rate limit on mutations, keyed by user', async () => {
    const limit = vi.fn(async () => ({ ok: true }))
    const { authed } = createFunctions(fakeBuilders(), {
      components,
      rateLimiter: { limit } as never,
      limits: { authed: 'apiWrites' },
    })

    await invoke(authed as never, 'mutation' as never, ctxWith(claims, { user: { role: 'admin' } }), () => 'done')
    expect(limit).toHaveBeenCalledWith(expect.anything(), 'apiWrites', { key: 'user-1', throws: true })

    // Queries never consume a limit.
    limit.mockClear()
    await invoke(authed, 'query', ctxWith(claims), () => 'read')
    expect(limit).not.toHaveBeenCalled()
  })

  it('spends the limit a function names instead, or none for false', async () => {
    const limit = vi.fn(async () => ({ ok: true }))
    const { authed } = createFunctions(fakeBuilders(), { components, rateLimiter: { limit } as never, limits: { authed: 'write' } })
    const fresh = ctxWith(claims, { user: { role: 'user' } })
    await invoke(authed, 'mutation', fresh, () => 'done', { limit: 'exportReport' })
    expect(limit).toHaveBeenCalledWith(expect.anything(), 'exportReport', { key: 'user-1', throws: true })
    limit.mockClear()
    await invoke(authed, 'action', fresh, () => 'done', { limit: false })
    expect(limit).not.toHaveBeenCalled()
    await expect(invoke(authed, 'mutation', fresh, () => 'x', { limit: '' })).rejects.toThrow(/limit is the name of a limit/)
  })

  it('refuses a limit the rate limiter does not define when the function is defined, not at its first call', () => {
    const limit = vi.fn(async () => ({ ok: true }))
    const { authed } = createFunctions(fakeBuilders(), { components, rateLimiter: { limit } as never, limits: { authed: 'write' }, limitNames: ['write', 'exportReport'] })
    expect(() => authed.mutation({ args: {}, limit: 'exportRepot', handler: () => null } as never)).toThrow(/limit "exportRepot" is no limit of this backend/)
    expect(() => authed.mutation({ args: {}, limit: 'exportReport', handler: () => null } as never)).not.toThrow()
  })
})

describe('one createFunctions call', () => {
  it('returns setUserRole, an internal mutation, beside the tiers', () => {
    const { setUserRole } = createFunctions(fakeBuilders(), { components })
    expect(setUserRole.isInternal).toBe(true)
    expect(setUserRole.isMutation).toBe(true)
  })

  it('refuses an administrator\'s visit on a sensitive function, in every kind, and lets it in elsewhere', async () => {
    const { authed, workspace } = createFunctions(fakeBuilders(), { components })
    const visit = { ...claims, impersonatedBy: 'admin-1' }
    const rows = { user: { role: 'user' }, member: { role: 'member' }, organization: { slug: 'acme', name: 'Acme' } }
    const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))
    for (const kind of ['query', 'mutation', 'action'] as const) {
      for (const tier of [authed, workspace]) {
        expect(await refusal(invoke(tier, kind, ctxWith(visit, rows), () => 'x', { sensitive: true })), kind)
          .toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
        expect(await invoke(tier, kind, ctxWith(visit, rows), () => 'ran'), kind).toBe('ran')
      }
    }
  })

  it('refuses a declaration that cannot work when the function is defined', async () => {
    const { authed, admin } = createFunctions(fakeBuilders(), { components })
    await expect(invoke(authed, 'mutation', ctxWith(claims), () => 'x', { sensitive: 'yes' })).rejects.toThrow(/sensitive is true/)
    await expect(invoke(authed, 'mutation', ctxWith(claims), () => 'x', { permission: 'members:manage' })).rejects.toThrow(/for the member builder/)
    await expect(invoke(admin, 'mutation', ctxWith(claims), () => 'x', { feature: 'reports' })).rejects.toThrow(/user and member builders/)
  })
})

describe('a function\'s feature', () => {
  const rows = { user: { role: 'admin' }, member: { role: 'member' }, organization: { slug: 'acme', name: 'Acme' } }
  const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))

  /** A billing whose plan grants `granted`. */
  function billingGranting(...granted: string[]) {
    return {
      requireFeature: vi.fn(async (_ctx: unknown, feature: string) => {
        if (!granted.includes(feature)) throw backendError('feature_required', { feature, plans: ['pro'], packs: [] })
      }),
    }
  }

  it('needs billing in the options, and a feature key, when the function is defined', async () => {
    const { workspace } = createFunctions(fakeBuilders(), { components })
    await expect(invoke(workspace, 'query', ctxWith(claims, rows), () => 'x', { feature: 'reports' })).rejects.toThrow(/feature needs billing/)
    const { workspace: billed } = createFunctions(fakeBuilders(), { components, billing: billingGranting() })
    await expect(invoke(billed, 'query', ctxWith(claims, rows), () => 'x', { feature: '' })).rejects.toThrow(/non-empty string/)
  })

  it('is the member builder plus the feature: ctx.workspace for a plan that grants it, feature_required otherwise', async () => {
    const billing = billingGranting('reports')
    const { workspace } = createFunctions(fakeBuilders(), { components, billing })
    for (const kind of ['query', 'mutation', 'action'] as const) {
      expect(await invoke(workspace, kind, ctxWith(claims, rows), ctx => (ctx as { workspace: unknown }).workspace, { feature: 'reports' }), kind)
        .toStrictEqual({ id: 'org-1', slug: 'acme', name: 'Acme', role: 'member', permissions: [] })
      expect(await refusal(invoke(workspace, kind, ctxWith(claims, rows), () => 'x', { feature: 'audit' })), kind)
        .toMatchObject({ code: 'feature_required', data: { feature: 'audit', plans: ['pro'] } })
    }
  })

  it('refuses who may not call it at all before the feature is read: a stranger, a non-member', async () => {
    const billing = billingGranting()
    const { workspace } = createFunctions(fakeBuilders(), { components, billing })
    expect(await refusal(invoke(workspace, 'query', ctxWith(null), () => 'x', { feature: 'reports' }))).toMatchObject({ code: 'unauthenticated' })
    expect(await refusal(invoke(workspace, 'query', ctxWith(claims, {}), () => 'x', { feature: 'reports' }))).toMatchObject({ code: 'forbidden', data: { reason: 'not_member' } })
    expect(billing.requireFeature).not.toHaveBeenCalled()
  })

  it('asks for a recent sign-in last, of a caller the feature lets in', async () => {
    const { workspace } = createFunctions(fakeBuilders(), { components, billing: billingGranting('reports') })
    const old = { ...claims, sessionId: 'session-1', authTime: Date.now() - 11 * 60_000 }
    expect(await refusal(invoke(workspace, 'mutation', ctxWith(old, rows), () => 'x', { feature: 'audit', recentSignIn: true }))).toMatchObject({ code: 'feature_required' })
    expect(await refusal(invoke(workspace, 'mutation', ctxWith(old, rows), () => 'x', { feature: 'reports', recentSignIn: true }))).toMatchObject({ code: 'reauthentication_required' })
    const recent = { ...old, authTime: Date.now() - 60_000 }
    expect(await invoke(workspace, 'mutation', ctxWith(recent, rows), () => 'ran', { feature: 'reports', recentSignIn: true })).toBe('ran')
  })

  it('is built from the builders and options it is created with: its writes go through that mutation and spend limits.workspace', async () => {
    const limit = vi.fn(async () => ({ ok: true }))
    // An app's trigger-wrapped mutation, passed to the one createFunctions call.
    const builders = fakeBuilders()
    const triggered = vi.fn((definition: unknown) => (builders.mutation as unknown as (definition: unknown) => unknown)(definition))
    const { workspace } = createFunctions({ ...builders, mutation: triggered as never }, {
      components,
      rateLimiter: { limit } as never,
      limits: { workspace: 'apiWrites' },
      billing: billingGranting('reports'),
    })
    expect(await invoke(workspace, 'mutation', ctxWith(claims, rows), () => 'done', { feature: 'reports' })).toBe('done')
    expect(triggered).toHaveBeenCalledOnce()
    expect(limit).toHaveBeenCalledWith(expect.anything(), 'apiWrites', { key: 'user-1', throws: true })
    // A refusal spends nothing: the limit is taken of a caller the feature lets in.
    limit.mockClear()
    expect(await refusal(invoke(workspace, 'action', ctxWith(claims, rows), () => 'x', { feature: 'audit' }))).toMatchObject({ code: 'feature_required' })
    expect(limit).not.toHaveBeenCalled()
  })
})
