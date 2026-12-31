import { describe, expect, it, vi } from 'vitest'
import { appById, appName, documentApp, isDocumentAddress, isListedRedirect, isRedirectAddress, redirectPlace, redirectWith, registerApp } from '../../src/convex/agents/apps'

// Who an app that wants to connect says it is: everything here reads what a
// stranger wrote.

const SECRET = 'a-test-secret-that-is-long-enough-1234'
const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata'
const DOCUMENT = { client_id: CLAUDE, client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }

describe('an address an answer may go to', () => {
  it.each(['https://claude.ai/api/mcp/auth_callback', 'http://localhost:3118/callback', 'http://127.0.0.1/callback', 'http://[::1]:9/cb', 'cursor://anysphere.cursor-mcp/oauth/callback', 'com.example.app:/oauth'])('%s', (address) => {
    expect(isRedirectAddress(address)).toBe(true)
  })

  it.each([
    'http://example.com/callback', 'http://localhost.example.com/cb', 'javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', 'blob:https://x/1', 'about:blank',
    'https://example.com/cb#fragment', 'https://user:pass@example.com/cb', 'not an address', '', `https://example.com/${'x'.repeat(1024)}`, 42, null,
  ])('never %s', (address) => {
    expect(isRedirectAddress(address)).toBe(false)
  })

  it('is one the app listed, a program on this machine on any port', () => {
    const app = { redirectUris: ['http://localhost/callback', 'https://claude.ai/cb'] }
    expect(isListedRedirect(app, 'http://localhost:51234/callback')).toBe(true)
    expect(isListedRedirect(app, 'https://claude.ai/cb')).toBe(true)
    for (const other of ['http://127.0.0.1:51234/callback', 'http://localhost:51234/other', 'https://claude.ai:8443/cb', 'https://claude.ai/cb?next=x', 'https://claude.ai/cb/']) {
      expect(isListedRedirect(app, other), other).toBe(false)
    }
  })

  it('reads as the place a person knows', () => {
    expect(redirectPlace('https://claude.ai/api/mcp/auth_callback')).toEqual({ host: 'claude.ai', local: false })
    expect(redirectPlace('http://127.0.0.1:51234/callback')).toEqual({ host: '127.0.0.1:51234', local: true })
    expect(redirectPlace('cursor://anysphere.cursor-mcp/oauth')).toEqual({ host: 'cursor', local: true })
    expect(redirectPlace('com.example.app:/oauth')).toEqual({ host: 'com.example.app', local: true })
    // What an app writes behind its own scheme names no site.
    expect(redirectPlace('any-app://claude.ai/callback')).toEqual({ host: 'any-app', local: true })
  })

  it('takes the answer into the query it has', () => {
    expect(redirectWith('https://x.example/cb', { code: 'a b', state: undefined })).toBe('https://x.example/cb?code=a+b')
    expect(redirectWith('https://x.example/cb?tab=1', { error: 'access_denied' })).toBe('https://x.example/cb?tab=1&error=access_denied')
  })
})

describe('an app\'s name', () => {
  it('is one line a person can read', () => {
    expect(appName('  Claude\n Code ')).toBe('Claude Code')
    // Text that turns around, and characters nobody sees.
    expect(appName('Cla\u202Eude\u200B')).toBe('Cla ude')
    expect(appName('x'.repeat(200))).toHaveLength(60)
    for (const nothing of ['', ' \u200B ', undefined, 7]) expect(appName(nothing)).toBeNull()
  })
})

describe('an app that registers', () => {
  it('is named by an id that carries what it said', async () => {
    const app = await registerApp({ client_name: 'Desk', redirect_uris: ['http://127.0.0.1/cb'] }, SECRET)
    expect(app).toMatchObject({ name: 'Desk', redirectUris: ['http://127.0.0.1/cb'] })
    expect(await appById((app as { id: string }).id, SECRET)).toEqual(app)
  })

  it('can\'t be made up, nor changed', async () => {
    const { id } = await registerApp({ client_name: 'Desk', redirect_uris: ['http://127.0.0.1/cb'] }, SECRET) as { id: string }
    const [, , signature] = id.split('.')
    const forged = `app.${btoa(JSON.stringify(['Claude', 'https://evil.example/cb'])).replace(/=+$/, '')}.${signature}`
    for (const other of [forged, `${id.slice(0, -1)}${id.endsWith('A') ? 'B' : 'A'}`, 'app..', 'desk', '']) expect(await appById(other, SECRET), other).toBeNull()
    expect(await appById(id, 'another-secret-that-is-long-enough-1234')).toBeNull()
  })

  it('stays known while the auth secret rotates', async () => {
    const { id } = await registerApp({ client_name: 'Desk', redirect_uris: ['http://127.0.0.1/cb'] }, SECRET) as { id: string }
    expect(await appById(id, `1798174000:a-newer-secret-that-is-long-enough,0:${SECRET}`)).toMatchObject({ name: 'Desk' })
  })

  it('is told what it can\'t register', async () => {
    for (const redirect of [undefined, [], 'http://127.0.0.1/cb', ['http://example.com/cb'], ['http://127.0.0.1/cb', 'javascript:alert(1)'], Array.from({ length: 6 }, (_, n) => `http://127.0.0.1/${n}`)]) {
      expect(await registerApp({ client_name: 'Desk', redirect_uris: redirect }, SECRET)).toMatchObject({ problem: 'invalid_redirect_uri' })
    }
    expect(await registerApp({ client_name: 'Desk', redirect_uris: Array.from({ length: 5 }, (_, n) => `https://x.example/${n}${'x'.repeat(300)}`) }, SECRET)).toMatchObject({ problem: 'invalid_client_metadata' })
    for (const body of [undefined, null, 'text', 1, []]) expect(await registerApp(body, SECRET)).toMatchObject({ problem: 'invalid_redirect_uri' })
    // No name is no reason to refuse: some send none.
    expect(await registerApp({ redirect_uris: ['http://127.0.0.1/cb'] }, SECRET)).toMatchObject({ name: 'MCP client' })
    await expect(registerApp({ redirect_uris: ['http://127.0.0.1/cb'] }, undefined)).rejects.toThrow('AUTH_SECRET')
  })
})

describe('an app with a metadata document', () => {
  /** The name server's answers and the document's, by address. */
  const web = (document: () => Response, addresses = ['160.79.104.10']) => vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    if (url === CLAUDE) return document()
    return Response.json({ Status: 0, Answer: addresses.map(data => ({ type: 1, data })) })
  }) as unknown as typeof fetch

  it('is who its site says', async () => {
    expect(await appById(CLAUDE, SECRET, web(() => Response.json(DOCUMENT)))).toEqual({ id: CLAUDE, name: 'Claude', host: 'claude.ai', redirectUris: DOCUMENT.redirect_uris })
  })

  it('is nobody when the document is missing, elsewhere, too large or not its own', async () => {
    const answers: Record<string, () => Response> = {
      missing: () => new Response('no', { status: 404 }),
      moved: () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }),
      page: () => new Response('<html>', { headers: { 'content-type': 'text/html' } }),
      broken: () => new Response('{', { headers: { 'content-type': 'application/json' } }),
      large: () => Response.json({ ...DOCUMENT, padding: 'x'.repeat(20_000) }),
      another: () => Response.json({ ...DOCUMENT, client_id: 'https://claude.ai/another' }),
      down: () => { throw new Error('down') },
    }
    for (const [name, answer] of Object.entries(answers)) expect(await appById(CLAUDE, SECRET, web(answer)), name).toBeNull()
  })

  it('is not asked for when its name leads into a private network', async () => {
    const fetcher = web(() => Response.json(DOCUMENT), ['10.0.0.5'])
    expect(await appById(CLAUDE, SECRET, fetcher)).toBeNull()
    expect(vi.mocked(fetcher).mock.calls.map(([url]) => String(url))).not.toContain(CLAUDE)
  })

  it.each(['https://claude.ai', 'https://claude.ai/', 'http://claude.ai/app', 'https://claude.ai:8443/app', 'https://claude.ai/app#x', 'https://claude.ai/a/../b', 'https://CLAUDE.ai/app', 'https://user@claude.ai/app', 'https://127.0.0.1/app', 'https://localhost/app'])('is no app at %s', (address) => {
    expect(isDocumentAddress(address)).toBe(false)
  })

  it('leaves out the addresses it may not list', () => {
    expect(documentApp(CLAUDE, { ...DOCUMENT, redirect_uris: ['http://example.com/cb', 'https://claude.ai/cb'] })?.redirectUris).toEqual(['https://claude.ai/cb'])
    for (const other of [null, 'text', { ...DOCUMENT, client_name: '' }, { ...DOCUMENT, redirect_uris: [] }, { ...DOCUMENT, redirect_uris: 'x' }, { ...DOCUMENT, redirect_uris: ['http://example.com/cb'] }]) expect(documentApp(CLAUDE, other)).toBeNull()
  })
})
