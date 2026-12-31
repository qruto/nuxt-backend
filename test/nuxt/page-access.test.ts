import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, onScopeDispose, ref } from 'vue'
import type { RouteLocationNormalized } from 'vue-router'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { getFunctionName, makeFunctionReference } from 'convex/server'
import { ConvexError } from 'convex/values'
import { useNuxtApp, useRuntimeConfig } from '#imports'
import type { WorkspacesView } from 'nuxt-backend/auth'

// The page guard, `definePageMeta({ auth: { admin, role, workspace, permission, feature, hidden } })`:
// its rules read off the matched routes, the decision for a signed-in person,
// the 403 an error page renders, and the global middleware in the browser,
// on the test's own Nuxt app, with the session and the auth client standing
// in. The server's subject is checked here against a stubbed token and
// deployment; the server render's whole leg runs in the starter's production
// build (test/e2e/starter.test.ts).

/** The session the auth client holds, and the calls the guard makes on it. */
const session = ref<{ data: unknown, error?: unknown, isPending: boolean }>({ data: null, isPending: false })
/** The session store's subscriptions still open: Better Auth's `useSession` drops one when its scope stops. */
let sessionListeners = 0
const useSession = vi.fn(() => {
  sessionListeners++
  onScopeDispose(() => sessionListeners--)
  return session
})
const authClient = { useSession }
// The base module loads the client on first use; the guard asks the loaded client.
const loadAuthClient = vi.fn(async () => authClient)
vi.mock('nuxt-convex-module/better-auth/client', () => ({ loadAuthClient }))

// The server's token for the request: what `backendAuth(event).getToken()` answers.
const getToken = vi.fn(async (): Promise<string | null> => null)
// The plan's features, as the deployment answers `billing:getFeatures` for the person.
const features = ref<{ benefits: Array<{ metadata?: Record<string, unknown> }> } | null>({ benefits: [] })
/** What `getWorkspaces` answers a plain member of the active workspace, with what the role lets them do. */
const inWorkspace = (...permissions: string[]): WorkspacesView => ({
  workspaces: [
    { id: 'org-0', name: 'Own', slug: 'own', logo: null, createdAt: 1, role: 'owner', roleName: null, permissions: ['billing:manage', 'strips:write'] },
    { id: 'org-1', name: 'Acme', slug: 'acme', logo: null, createdAt: 1, role: 'member', roleName: null, permissions },
  ],
  current: { id: 'org-1', members: [], invitations: [] },
  received: [],
})
const workspaces = ref<WorkspacesView | null>(inWorkspace())
/** The deployment's two reads for the guard, by name. */
const deployed = async (reference: unknown) => {
  const name = getFunctionName(reference as never)
  if (name === 'backend:getFeatures') return features.value
  if (name === 'backend:getWorkspaces') return workspaces.value
  throw new Error(`Could not find public function ${name}`)
}
const fetchAuthQuery = vi.fn(deployed)
vi.mock('nuxt-convex-module/better-auth/server', () => ({ convexBetterAuthNuxt: () => ({ getToken, fetchAuthQuery }) }))
const convexQuery = vi.fn(deployed)
vi.mock('nuxt-convex-module/client', async original => ({
  ...await original<Record<string, unknown>>(),
  useConvex: () => ({ query: convexQuery }),
}))

const { navigateTo } = vi.hoisted(() => ({ navigateTo: vi.fn((to: unknown) => to) }))
mockNuxtImport('navigateTo', () => navigateTo)

const { pageAccessRules } = await import('../../src/runtime/auth/utils/page-rules')
const { accessDenial, accessDeniedError, accessDeniedData, hiddenPageError, sitePath } = await import('../../src/runtime/auth/utils/page-access')
const { guardQueries, serverSubject, tokenClaims } = await import('../../src/runtime/auth/utils/page-guard')
const { BackendApiKey } = await import('../../src/runtime/core/utils/namespace')
const { default: middleware } = await import('../../src/runtime/middleware/page-access')

/** A route as the router hands it to a middleware: the matched records' meta, a parent's first. */
function route(fullPath: string, ...metas: Array<Record<string, unknown>>): RouteLocationNormalized {
  const url = new URL(fullPath, 'http://route.invalid')
  return { path: url.pathname, fullPath, query: {}, hash: '', params: {}, name: undefined, meta: Object.assign({}, ...metas), matched: metas.map(meta => ({ meta })), redirectedFrom: undefined } as unknown as RouteLocationNormalized
}

/** A signed-in person with this role field (several comma-separated). */
const signedIn = (role?: string, extra: Record<string, unknown> = {}) => {
  session.value = { data: { session: { id: 's1' }, user: { id: 'u1', email: 'ada@example.com', ...(role === undefined ? {} : { role }), ...extra } }, isPending: false }
}

/** Run the middleware in the app's context, as the router would. */
const guard = (to: RouteLocationNormalized) => useNuxtApp().runWithContext(() => middleware(to, route('/')))

beforeEach(() => {
  vi.clearAllMocks()
  session.value = { data: null, isPending: false }
  convexQuery.mockImplementation(deployed)
  fetchAuthQuery.mockImplementation(deployed)
  workspaces.value = inWorkspace()
  features.value = { benefits: [] }
  const nuxtApp = useNuxtApp()
  nuxtApp.isHydrating = false
  const config = useRuntimeConfig().public as Record<string, unknown>
  config.backend = { ...(config.backend as object), pages: { login: '/signin', auth: '/api/auth' } }
})

describe('the rules a page declares', () => {
  it('gathers every matched record\'s rules, a parent\'s first, and skips a page without', () => {
    expect(pageAccessRules(route('/about', {}))).toEqual([])
    expect(pageAccessRules(route('/team/admin', { auth: { permission: 'members:manage' } }, {}, { auth: { role: 'admin' } }))).toEqual([{ permission: 'members:manage' }, { role: 'admin' }])
    expect(pageAccessRules(route('/x', { auth: false }))).toEqual([])
  })

  it('fails closed on rules that are not an object: `true` asks for a sign-in, anything else refuses', async () => {
    expect(pageAccessRules(route('/x', { auth: true }))).toEqual([{}])
    const admin = { role: 'admin', administrator: true, banned: false, permissions: async () => ['billing:manage'], hasFeature: async () => true }
    for (const auth of ['admin', 1, ['admin']]) {
      const rules = pageAccessRules(route('/x', { auth }))
      expect(rules).toHaveLength(1)
      expect(await accessDenial(rules, admin), JSON.stringify(auth)).toBe('role')
    }
  })
})

describe('the decision for a signed-in person', () => {
  const subject = (role: string, more: { administrator?: boolean, banned?: boolean, permissions?: string[], features?: string[] } = {}) => {
    const permissions = vi.fn(async () => more.permissions ?? null)
    const hasFeature = vi.fn(async (feature: string) => (more.features ?? []).includes(feature))
    return { permissions, hasFeature, value: { role, administrator: more.administrator ?? false, banned: more.banned ?? false, permissions, hasFeature } }
  }

  it('lets in anyone signed in when the page names no rule', async () => {
    expect(await accessDenial([{}], subject('user').value)).toBeNull()
  })

  it('reads an app-wide role the way hasRole does: any of the page\'s, any of the person\'s', async () => {
    expect(await accessDenial([{ role: 'admin' }], subject('user').value)).toBe('role')
    expect(await accessDenial([{ role: 'admin' }], subject('admin').value)).toBeNull()
    expect(await accessDenial([{ role: ['editor', 'admin'] }], subject('user, editor').value)).toBeNull()
    expect(await accessDenial([{ role: [] }], subject('admin').value)).toBe('role')
  })

  it('lets an administrator in by the server\'s word alone, whatever the role is called', async () => {
    expect(await accessDenial([{ admin: true }], subject('support', { administrator: true }).value)).toBeNull()
    expect(await accessDenial([{ admin: true }], subject('admin').value)).toBe('role')
    expect(await accessDenial([{ admin: true, role: 'editor' }], subject('support', { administrator: true }).value)).toBe('role')
    // What the type refuses closes the page too, a misread `false` included.
    for (const admin of [false, 'yes', 1]) expect(await accessDenial([{ admin } as never], subject('admin', { administrator: true }).value), String(admin)).toBe('role')
  })

  it('reads the plan\'s features only for a page that asks for one, after the workspace', async () => {
    const { value, hasFeature } = subject('user', { permissions: [], features: ['hd_export'] })
    expect(await accessDenial([{ role: 'user' }], value)).toBeNull()
    expect(hasFeature).not.toHaveBeenCalled()
    expect(await accessDenial([{ workspace: true, feature: 'hd_export' }], value)).toBeNull()
    expect(await accessDenial([{ feature: 'sso' }], value)).toBe('feature')
    expect(await accessDenial([{ feature: '' }], value)).toBe('feature')
    expect(await accessDenial([{ workspace: true, feature: 'hd_export' }], subject('user', { features: ['hd_export'] }).value)).toBe('workspace')
  })

  it('reads what the person may do in the workspace only for a page that asks, once, and refuses without a workspace', async () => {
    const { value, permissions } = subject('user', { permissions: ['strips:write'] })
    expect(await accessDenial([{ role: 'user' }], value)).toBeNull()
    expect(permissions).not.toHaveBeenCalled()
    expect(await accessDenial([{ workspace: true }, { permission: 'strips:write' }], value)).toBeNull()
    expect(permissions).toHaveBeenCalledTimes(1)
    expect(await accessDenial([{ permission: 'billing:manage' }], value)).toBe('permission')
    expect(await accessDenial([{ permission: 'strips:write' }], subject('user').value)).toBe('workspace')
    expect(await accessDenial([{ workspace: true }], subject('user').value)).toBe('workspace')
  })

  it('refuses a workspace rule that is not `true`, a role\'s name from before permissions included', async () => {
    const { value } = subject('user', { permissions: ['billing:manage'] })
    for (const workspace of [false, 'owner', ['owner', 'admin'], 1]) expect(await accessDenial([{ workspace } as never], value), String(workspace)).toBe('workspace')
    for (const permission of [['billing:manage'], true, '']) expect(await accessDenial([{ permission } as never], value), String(permission)).toBe('permission')
  })

  it('holds every matched record\'s rules: a parent\'s too', async () => {
    const { value } = subject('admin', { permissions: ['strips:write'] })
    expect(await accessDenial([{ role: 'admin' }, { permission: 'members:manage' }], value)).toBe('permission')
    expect(await accessDenial([{ permission: 'strips:write' }, { role: 'editor' }], value)).toBe('role')
  })

  it('refuses a banned account any page with rules', async () => {
    expect(await accessDenial([{}], subject('admin', { banned: true }).value)).toBe('banned')
  })

  it('refuses a page whose rules name a key that is no rule, rather than open it to everyone signed in', async () => {
    // Development names the key in a warning.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { value } = subject('admin', { permissions: ['billing:manage'] })
      for (const rules of [{ roles: 'admin' }, { workspaceRole: 'owner' }, { role: 'admin', permissions: ['billing:manage'] }]) {
        expect(await accessDenial([rules as never], value), JSON.stringify(rules)).toBe('role')
      }
      expect(await accessDenial([{}, { roles: 'admin' } as never], value)).toBe('role')
    }
    finally {
      warn.mockRestore()
    }
  })
})

describe('the 403', () => {
  it('is fatal, so the error page renders on a navigation too, and names the rule and the page, never the role', () => {
    const error = accessDeniedError('role', '/admin?tab=users')
    expect(error.statusCode).toBe(403)
    expect(error.fatal).toBe(true)
    expect(error.data).toEqual({ reason: 'role', path: '/admin?tab=users' })
  })

  it('reads back from an error page\'s error, as an object or as the JSON a server render may hand over', () => {
    expect(accessDeniedData({ data: { reason: 'workspace', path: '/team' } })).toEqual({ reason: 'workspace', path: '/team' })
    expect(accessDeniedData({ data: JSON.stringify({ reason: 'banned', path: '/x' }) })).toEqual({ reason: 'banned', path: '/x' })
    expect(accessDeniedData({ statusCode: 403 })).toBeUndefined()
    expect(accessDeniedData({ data: { reason: 'admin', path: '/x' } })).toBeUndefined()
    expect(accessDeniedData({ data: '{not json' })).toBeUndefined()
    expect(accessDeniedData(null)).toBeUndefined()
  })

  it('keeps the way back on this site', () => {
    expect(accessDeniedData({ data: { reason: 'role', path: 'https://evil.example/' } })?.path).toBe('/')
    expect(accessDeniedData({ data: { reason: 'role', path: '//evil.example/' } })?.path).toBe('/')
    // A browser reads a backslash as a slash: `/\\evil.example` is `//evil.example`.
    expect(accessDeniedData({ data: { reason: 'role', path: '/\\evil.example/' } })?.path).toBe('/')
    expect(accessDeniedData({ data: { reason: 'role', path: '/\\/evil.example/' } })?.path).toBe('/')
    expect(accessDeniedData({ data: { reason: 'role', path: '/admin?tab=users#top' } })?.path).toBe('/admin?tab=users#top')
    expect(sitePath('/a\\b')).toBe('/a\\b')
    expect(sitePath('admin')).toBeUndefined()
  })
})

describe('the server token\'s claims', () => {
  const encode = (value: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

  it('reads the payload of a JWT, non-ASCII names included', () => {
    expect(tokenClaims(`h.${encode({ role: 'admin', banned: false, name: 'Zoë Ådahl ✓' })}.s`)).toEqual({ role: 'admin', banned: false, name: 'Zoë Ådahl ✓' })
  })

  it('reads nothing from what is not one', () => {
    expect(tokenClaims('opaque')).toEqual({})
    expect(tokenClaims('h.%%%.s')).toEqual({})
    expect(tokenClaims(`h.${encode(['role'])}.s`)).toEqual({})
  })
})

describe('the signed-in person on a server render', () => {
  /** An unsigned JWT with these claims, as the auth server's token carries them. */
  const jwt = (claims: Record<string, unknown>) => `h.${btoa(JSON.stringify(claims)).replace(/=+$/, '')}.s`
  const fetched: string[] = []
  const context = (answer: unknown = null, cookie?: string) => ({
    loginPath: '/signin',
    authRoute: '/api/auth',
    event: {} as never,
    cookie,
    fetch: vi.fn(async (url: string) => {
      fetched.push(url)
      if (answer instanceof Error) throw answer
      return answer
    }),
  })
  /** What the request's fetch throws for an answer with this status. */
  const answered = (status: number) => Object.assign(new Error(String(status)), { status })

  beforeEach(() => {
    fetched.length = 0
  })

  it('is no one without a request, or without a token for it', async () => {
    expect(await serverSubject({ ...context(), event: undefined })).toBeNull()
    expect(getToken).not.toHaveBeenCalled()
    getToken.mockResolvedValueOnce(null)
    expect(await serverSubject(context())).toBeNull()
  })

  it('reads the role and the ban from the token the server fetched, and the features from the deployment as the person', async () => {
    getToken.mockResolvedValueOnce(jwt({ sub: 'u1', role: 'user, moderator', banned: false }))
    const person = (await serverSubject(context()))!
    expect(person).toMatchObject({ role: 'user, moderator', banned: false })
    expect(await accessDenial([{ role: 'moderator' }], person)).toBeNull()
    expect(await accessDenial([{ role: 'admin' }], person)).toBe('role')
    expect(await accessDenial([{ feature: 'hd_export' }], person)).toBe('feature')
    features.value = { benefits: [{ metadata: { key: 'hd_export' } }] }
    expect(await accessDenial([{ feature: 'hd_export' }], person)).toBeNull()
    expect(fetchAuthQuery).toHaveBeenCalled()
    // A deployment that refuses the read (billing is off) grants none; one that did not answer decided nothing.
    fetchAuthQuery.mockRejectedValueOnce(new ConvexError({ code: 'unavailable', service: 'billing' }))
    expect(await accessDenial([{ feature: 'hd_export' }], person)).toBe('feature')
    fetchAuthQuery.mockRejectedValueOnce(new Error('offline'))
    await expect(accessDenial([{ feature: 'hd_export' }], person)).rejects.toMatchObject({ statusCode: 503, fatal: true })

    getToken.mockResolvedValueOnce(jwt({ sub: 'u2', role: 'admin', banned: true }))
    expect(await accessDenial([{}], (await serverSubject(context()))!)).toBe('banned')
    // An administrator by the token's own claim: `adminRoles` and `adminUserIds` are the server's to read.
    getToken.mockResolvedValueOnce(jwt({ sub: 'u4', role: 'support', administrator: true }))
    expect(await accessDenial([{ admin: true, hidden: true }], (await serverSubject(context()))!)).toBeNull()
    getToken.mockResolvedValueOnce(jwt({ sub: 'u5', role: 'admin' }))
    expect(await accessDenial([{ admin: true, hidden: true }], (await serverSubject(context()))!)).toBe('role')
    // No role claim reads as the default role.
    getToken.mockResolvedValueOnce(jwt({ sub: 'u3' }))
    expect((await serverSubject(context()))!.role).toBe('user')
  })

  it('asks the deployment what the person may do in the active workspace, as the person, only for a page that asks', async () => {
    getToken.mockResolvedValueOnce(jwt({ sub: 'u1', role: 'user' }))
    const person = (await serverSubject(context()))!
    expect(await accessDenial([{ role: 'user' }], person)).toBeNull()
    expect(fetchAuthQuery).not.toHaveBeenCalled()
    workspaces.value = inWorkspace('members:manage')
    expect(await accessDenial([{ permission: 'members:manage' }], person)).toBeNull()
    expect(fetchAuthQuery).toHaveBeenCalledTimes(1)
    expect(fetched).toEqual([])
    // What the role holds in another workspace says nothing about this one.
    expect(await accessDenial([{ permission: 'billing:manage' }], person)).toBe('permission')
    // No active workspace and an answer for nobody pass nobody, and so does the deployment's refusal.
    for (const answer of [{ ...inWorkspace('members:manage'), current: null }, null]) {
      workspaces.value = answer
      expect(await accessDenial([{ workspace: true }], person)).toBe('workspace')
    }
    fetchAuthQuery.mockRejectedValueOnce(new ConvexError({ code: 'unauthenticated' }))
    expect(await accessDenial([{ workspace: true }], person)).toBe('workspace')
    // One that did not answer decided nothing.
    fetchAuthQuery.mockRejectedValueOnce(new Error('offline'))
    await expect(accessDenial([{ workspace: true }], person)).rejects.toMatchObject({ statusCode: 503 })
  })

  it('answers 503 when the token cannot be fetched, rather than decide without it', async () => {
    const down = new Error('auth server down')
    getToken.mockRejectedValueOnce(down)
    // The cause is for the server's log: the page says only that it can't load.
    await expect(serverSubject(context())).rejects.toMatchObject({ statusCode: 503, message: 'Service Unavailable', fatal: true, cause: down })
  })

  it('asks once more for a session cookie without a token, which a failing auth server answers too', async () => {
    const cookie = 'theme=dark; __Secure-better-auth.session_token=abc'
    // The session ended, or the server refused it: signed out.
    expect(await serverSubject(context(null, cookie))).toBeNull()
    expect(fetched).toEqual(['/api/auth/get-session'])
    expect(await serverSubject(context(answered(401), cookie))).toBeNull()
    for (const failure of [answered(503), answered(429), new Error('fetch failed')]) {
      await expect(serverSubject(context(failure, cookie))).rejects.toMatchObject({ statusCode: 503 })
    }
    // Without the cookie nobody is signed in, whatever the server would say.
    fetched.length = 0
    expect(await serverSubject(context(answered(503), 'theme=dark'))).toBeNull()
    expect(fetched).toEqual([])
  })
})

describe('the page guard in the browser', () => {
  it('passes a page without rules without touching the session', async () => {
    expect(await guard(route('/about', {}))).toBeUndefined()
    expect(loadAuthClient).not.toHaveBeenCalled()
    expect(useSession).not.toHaveBeenCalled()
  })

  it('loads the auth client and decides on the session it answers, not one settled without it', async () => {
    signedIn('admin')
    expect(await guard(route('/admin', { auth: { role: 'admin' } }))).toBeUndefined()
    expect(loadAuthClient).toHaveBeenCalledTimes(1)
    expect(useSession).toHaveBeenCalledTimes(1)
  })

  it('asks for the client once more when its chunk did not load', async () => {
    signedIn('admin')
    loadAuthClient.mockRejectedValueOnce(new Error('Failed to fetch dynamically imported module'))
    expect(await guard(route('/admin', { auth: { role: 'admin' } }))).toBeUndefined()
    expect(loadAuthClient).toHaveBeenCalledTimes(2)
  })

  it('sends a signed-out visitor to /login when the packaged sign-in page is off', async () => {
    const config = useRuntimeConfig().public as Record<string, unknown>
    config.backend = { ...(config.backend as object), pages: { login: false } }
    expect(await guard(route('/account', { auth: true }))).toEqual({ path: '/login', query: { redirect: '/account' } })
  })

  it('sends a signed-out visitor to sign in, with the way back and no one-time code', async () => {
    const result = await guard(route('/oauth/admin?consent_code=secret&tab=keys', { auth: { role: 'admin' } }))
    expect(navigateTo).toHaveBeenCalledWith({ path: '/signin', query: { redirect: '/oauth/admin?tab=keys' } })
    expect(result).toEqual({ path: '/signin', query: { redirect: '/oauth/admin?tab=keys' } })
  })

  it('waits for a pending session before it decides', async () => {
    session.value = { data: null, isPending: true }
    const deciding = guard(route('/admin', { auth: { role: 'admin' } }))
    await nextTick()
    expect(navigateTo).not.toHaveBeenCalled()
    signedIn('admin')
    expect(await deciding).toBeUndefined()
    expect(navigateTo).not.toHaveBeenCalled()
  })

  it('answers a signed-in person who fails a rule with the 403', async () => {
    signedIn('user')
    const result = await guard(route('/admin', { auth: { role: 'admin' } }))
    expect(result).toMatchObject({ statusCode: 403, fatal: true, data: { reason: 'role', path: '/admin' } })
    expect(navigateTo).not.toHaveBeenCalled()
  })

  it('reads what the person may do in the active workspace fresh, for a page that asks', async () => {
    signedIn('user')
    const settings = () => guard(route('/team/settings', { auth: { permission: 'members:manage' } }))
    expect(await settings()).toMatchObject({ statusCode: 403, data: { reason: 'permission' } })
    workspaces.value = inWorkspace('members:manage')
    expect(await settings()).toBeUndefined()
    expect(convexQuery).toHaveBeenCalledTimes(2)
    // A refusal is an answer: no workspace.
    convexQuery.mockRejectedValueOnce(new ConvexError({ code: 'unauthenticated' }))
    expect(await settings()).toMatchObject({ data: { reason: 'workspace' } })
  })

  it('answers 503 while the backend does not say who the person is or what they hold', async () => {
    const page = (auth: Record<string, unknown> = {}) => route('/team/settings', { auth })
    const unavailable = { statusCode: 503, fatal: true }
    // The session could not be read: not signed out, so no detour to the sign-in page.
    for (const error of [{ status: 500 }, new TypeError('Failed to fetch')]) {
      session.value = { data: null, error, isPending: false }
      expect(await guard(page())).toMatchObject(unavailable)
    }
    expect(navigateTo).not.toHaveBeenCalled()
    // The auth server refused it: signed out.
    session.value = { data: null, error: { status: 401 }, isPending: false }
    await guard(page())
    expect(navigateTo).toHaveBeenCalledTimes(1)

    signedIn('user')
    // A session read before the outage still opens a page that asks for a sign-in alone.
    session.value = { ...session.value, error: { status: 500 } }
    expect(await guard(page())).toBeUndefined()
    convexQuery.mockRejectedValueOnce(new Error('[CONVEX Q(backend:getWorkspaces)] Server Error'))
    expect(await guard(page({ workspace: true }))).toMatchObject(unavailable)
    convexQuery.mockRejectedValueOnce(new Error('[CONVEX Q(backend:getFeatures)] Server Error'))
    expect(await guard(page({ feature: 'hd_export' }))).toMatchObject(unavailable)
  })

  it('keeps a hidden page hidden while the backend does not answer, and logs why', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const cause = { status: 500 }
    session.value = { data: null, error: cause, isPending: false }
    expect(await guard(route('/admin/featured', { auth: { admin: true, hidden: true } }))).toMatchObject({ statusCode: 404, fatal: true })
    expect(error).toHaveBeenCalledWith(expect.stringContaining('/admin/featured answers 404'), cause)
    error.mockRestore()
  })

  it('reads the plan\'s features once the session is known to the deployment, and refuses a banned account', async () => {
    signedIn('user')
    expect(await guard(route('/export', { auth: { feature: 'hd_export' } }))).toMatchObject({ statusCode: 403, data: { reason: 'feature' } })
    features.value = { benefits: [{ metadata: { key: 'hd_export' } }] }
    expect(await guard(route('/export', { auth: { feature: 'hd_export' } }))).toBeUndefined()
    expect(convexQuery).toHaveBeenCalledTimes(2)
    signedIn('admin', { banned: true })
    expect(await guard(route('/moderation', { auth: true }))).toMatchObject({ data: { reason: 'banned' } })
  })

  it('reads the deployment through the provided `api`, the packaged names without one', async () => {
    const names = () => Object.values(guardQueries(useNuxtApp())).map(query => getFunctionName(query))
    expect(names()).toEqual(['backend:getFeatures', 'backend:getWorkspaces'])
    const provides = useNuxtApp().vueApp._context.provides as Record<symbol, unknown>
    const before = provides[BackendApiKey as symbol]
    provides[BackendApiKey as symbol] = {
      auth: { getWorkspaces: makeFunctionReference('team:mine') },
      billing: { getFeatures: makeFunctionReference('shop:features') },
    }
    try {
      expect(names()).toEqual(['shop:features', 'team:mine'])
      convexQuery.mockImplementation(async reference => (getFunctionName(reference as never) === 'team:mine' ? inWorkspace('strips:write') : null))
      signedIn('user')
      expect(await guard(route('/strips/new', { auth: { permission: 'strips:write' } }))).toBeUndefined()
    }
    finally {
      provides[BackendApiKey as symbol] = before
    }
  })

  it('answers a hidden page with the 404 of a page that does not exist: to a refused person, and to a signed-out visitor', async () => {
    signedIn('user')
    expect(await guard(route('/admin/featured', { auth: { role: 'admin', hidden: true } }))).toMatchObject({ statusCode: 404, fatal: true })
    signedIn('admin')
    expect(await guard(route('/admin/featured', { auth: { role: 'admin', hidden: true } }))).toBeUndefined()
    session.value = { data: null, isPending: false }
    expect(await guard(route('/admin/featured', { auth: { role: 'admin', hidden: true } }))).toMatchObject({ statusCode: 404 })
    expect(navigateTo).not.toHaveBeenCalled()
    // Word for word what Nuxt's router says of a path without a page, which it answers on the server without `fatal`.
    expect(hiddenPageError('/x?y=1')).toMatchObject({ statusText: 'Page not found: /x?y=1', data: { path: '/x?y=1' }, fatal: true })
  })

  it('treats a session a recovery code opened as signed out: it may only save a passkey', async () => {
    signedIn('admin')
    session.value = { data: { ...session.value.data!, session: { passkeyRecovery: true } }, isPending: false } as never
    await guard(route('/moderation', { auth: true }))
    expect(navigateTo).toHaveBeenCalledWith(expect.objectContaining({ query: { redirect: '/moderation' } }))
  })

  it('hides the admin console\'s tab from everyone the console refuses, with no rule on the tab itself', async () => {
    // A tab is a child of the console (`hidden: true`, administrators alone) and says only `adminTab`.
    const tab = () => route('/admin/featured', { auth: { admin: true, hidden: true } }, { adminTab: { label: 'Featured' } })
    signedIn('user')
    const refused = await guard(tab())
    expect(refused).toMatchObject({ statusCode: 404, fatal: true })
    session.value = { data: null, isPending: false }
    expect(await guard(tab())).toMatchObject({ statusCode: 404 })
    signedIn('admin', { administrator: true })
    expect(await guard(tab())).toBeUndefined()
  })

  it('opens the console to every administrator the backend names, and not while one visits an account', async () => {
    const admin = () => route('/admin', { auth: { admin: true, hidden: true } })
    // By a role of the app's own (`adminRoles`), or by id with no role at all (`adminUserIds`).
    signedIn('support', { administrator: true })
    expect(await guard(admin())).toBeUndefined()
    signedIn(undefined, { administrator: true })
    expect(await guard(admin())).toBeUndefined()
    // A visit: the session is the visited account's, and the server never calls it an administrator's.
    session.value = { data: { session: { id: 's2', impersonatedBy: 'root' }, user: { id: 'u2', role: 'user', administrator: false } }, isPending: false }
    expect(await guard(admin())).toMatchObject({ statusCode: 404, fatal: true, data: { path: '/admin' } })
    expect(navigateTo).not.toHaveBeenCalled()
  })

  it('leaves the page the server rendered to the server\'s decision while it hydrates', async () => {
    const nuxtApp = useNuxtApp()
    nuxtApp.isHydrating = true
    nuxtApp.payload.serverRendered = true
    nuxtApp.payload.path = '/admin/?tab=users'
    try {
      expect(await guard(route('/admin?tab=users', { auth: { role: 'admin' } }))).toBeUndefined()
      expect(loadAuthClient).not.toHaveBeenCalled()
    }
    finally {
      nuxtApp.isHydrating = false
      nuxtApp.payload.path = undefined
    }
  })

  it('decides a page the server did not render, even while hydrating: a client-only redirect, or a prerendered payload', async () => {
    signedIn('user')
    const nuxtApp = useNuxtApp()
    nuxtApp.isHydrating = true
    nuxtApp.payload.serverRendered = true
    try {
      // A client-only plugin sends the person on from the page the server rendered.
      nuxtApp.payload.path = '/'
      expect(await guard(route('/admin', { auth: { role: 'admin' } }))).toMatchObject({ statusCode: 403, data: { reason: 'role' } })
      // A prerendered payload was rendered for no one.
      nuxtApp.payload.path = '/admin'
      nuxtApp.payload.prerenderedAt = Date.now()
      expect(await guard(route('/admin', { auth: { role: 'admin' } }))).toMatchObject({ statusCode: 403 })
    }
    finally {
      nuxtApp.isHydrating = false
      nuxtApp.payload.path = undefined
      nuxtApp.payload.prerenderedAt = undefined
    }
  })

  it('leaves no subscription on the session behind, a navigation after another', async () => {
    signedIn('admin')
    for (let turn = 0; turn < 3; turn++) expect(await guard(route('/admin', { auth: { role: 'admin' } }))).toBeUndefined()
    expect(sessionListeners).toBe(0)
    session.value = { data: null, isPending: true }
    const deciding = guard(route('/admin', { auth: { role: 'admin' } }))
    // While the session loads, the guard holds one subscription to it.
    await vi.waitFor(() => expect(sessionListeners).toBe(1))
    signedIn('admin')
    await deciding
    expect(useSession).toHaveBeenCalledTimes(4)
    expect(sessionListeners).toBe(0)
  })
})
