/// <reference types="vite/client" />
import { createPublicKey, verify } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { componentsGeneric, defineSchema, type FunctionReference, httpRouter, queryGeneric } from 'convex/server'
import { makeSignature } from 'better-auth/crypto'
import { backendTest } from 'nuxt-backend/test'
import { defineAuthConfig } from 'nuxt-backend/auth.config'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { setupAuth } from '#hub/auth'
import { setupEmail } from '#hub/email'
import { setupRateLimiter } from '#hub/rate-limit'
import { runRotate, type RotateDeps } from '../../src/cli/rotate'

// Convex keeps a key set it has read for up to ten minutes, by its URL, and
// refuses a session token whose key is not in it ("does this key match any key
// in the provider's JWKS?"). Here that check stands in front of the real auth
// routes, over the real component, and `env rotate AUTH_SECRET` runs step by
// step: a session's token has to pass between any two steps, and after them.

const SITE = 'https://happy-otter-123.convex.site'
const OLD = 'the-secret-every-app-starts-with-0123456789'
const NEW = 'the-secret-a-rotation-writes-9876543210abcd'
const DAY = 86_400_000

/** `signingKeys:rotate` and `signingKeys:retire`: internal, so the component's own types leave them out. */
type KeysMutation = FunctionReference<'mutation', 'internal', { keyVersion: number }, { expired?: number, removed?: number }>

const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> & { signingKeys: Record<'rotate' | 'retire', KeysMutation> } }
const { authComponent, createAuth } = setupAuth(components as never, queryGeneric, { email: setupEmail(components as never), rateLimiter: setupRateLimiter(components as never) as never })
const http = httpRouter()
authComponent.registerRoutes(http, createAuth as never)
const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './http.js': () => Promise.resolve({ default: http }),
})

let t: ReturnType<typeof testApp>

beforeEach(() => {
  vi.stubEnv('CONVEX_SITE_URL', SITE)
  vi.stubEnv('SITE_URL', 'http://localhost:3000')
  vi.stubEnv('AUTH_SECRET', OLD)
  t = testApp()
})
afterEach(() => {
  vi.unstubAllEnvs()
})

type Jwk = { kid: string } & Record<string, unknown>

/** Convex's half: the auth config of the moment, and every key set it has read, kept by URL. */
function convex() {
  const kept = new Map<string, Jwk[]>()
  return async (token: string): Promise<'accepted' | 'refused'> => {
    const { jwks: url } = defineAuthConfig().providers[0] as { jwks: string }
    if (!kept.has(url)) {
      const { pathname, search } = new URL(url)
      kept.set(url, (await (await t.fetch(`${pathname}${search}`)).json() as { keys: Jwk[] }).keys)
    }
    const [header, payload, signature] = token.split('.') as [string, string, string]
    const { kid } = JSON.parse(Buffer.from(header, 'base64url').toString()) as { kid: string }
    const jwk = kept.get(url)!.find(key => key.kid === kid)
    if (!jwk) return 'refused'
    const signed = verify('sha256', Buffer.from(`${header}.${payload}`), createPublicKey({ key: jwk as never, format: 'jwk' }), Buffer.from(signature, 'base64url'))
    return signed ? 'accepted' : 'refused'
  }
}

async function create(model: string, data: Record<string, unknown>): Promise<string> {
  return (await t.mutation(components.backend.adapter.create, { input: { model, data } } as never) as { _id: string })._id
}

/** Someone signed in: their session's cookie, signed with the secret that signs now. */
async function session(name: string, secret = OLD): Promise<string> {
  const now = Date.now()
  const userId = await create('user', { name, email: `${name}@example.com`, emailVerified: true, createdAt: now, updatedAt: now })
  await create('session', { userId, token: `token-${name}`, createdAt: now, updatedAt: now, expiresAt: now + DAY })
  return `better-auth.session_token=${encodeURIComponent(`token-${name}.${await makeSignature(`token-${name}`, secret)}`)}`
}

/** The token a page gets for its session, as each connection to Convex carries it; `null` when the session is over. */
async function tokenOf(cookie: string): Promise<string | null> {
  const response = await t.fetch('/api/auth/convex/token', { headers: { cookie, origin: 'http://localhost:3000' } })
  return response.ok ? (await response.json() as { token: string }).token : null
}

/** `env rotate AUTH_SECRET` on this deployment, with `between` run after each of its steps. */
async function rotate(options: { retire?: boolean }, between: (step: string) => Promise<void>) {
  const deps: RotateDeps = {
    getEnv: async () => process.env.AUTH_SECRET ?? null,
    setEnv: async (_root, _name, value) => {
      vi.stubEnv('AUTH_SECRET', value)
      await between('set AUTH_SECRET')
    },
    runKeys: async (_root, fn, keyVersion) => {
      const result = await t.mutation(components.backend.signingKeys[fn], { keyVersion })
      await between(`signingKeys:${fn}`)
      return result
    },
    staleInvites: async () => ({ count: 0, more: false }),
    newSecret: () => NEW,
  }
  return (await runRotate('/nowhere', 'AUTH_SECRET', options, () => {}, deps)).data
}

describe('the session signing keys, as Convex checks them', () => {
  it('several first sign-ins at once on an empty deployment all work', async () => {
    const check = convex()
    const cookies = await Promise.all(['ada', 'bob', 'cyd', 'dee'].map(name => session(name)))
    const tokens = await Promise.all(cookies.map(tokenOf))
    // The first one checked has Convex read the key set, maybe before the others' keys are stored: so there is one key.
    expect(new Set(tokens.map(token => token!.split('.')[0])).size).toBe(1)
    for (const token of tokens) expect(await check(token!)).toBe('accepted')
  })

  it('a session made right after a rotation works, and so does every one through it', async () => {
    const check = convex()
    const ada = await session('ada')
    const before = (await tokenOf(ada))!
    expect(await check(before)).toBe('accepted')

    const steps: string[] = []
    const report = await rotate({}, async (step) => {
      steps.push(step)
      // The token a tab holds from before, and the one its next refresh gets.
      expect(await check(before), `${step}: a token from before`).toBe('accepted')
      expect(await check((await tokenOf(ada))!), `${step}: a new token`).toBe('accepted')
    })
    expect(steps).toEqual(['set AUTH_SECRET', 'signingKeys:rotate'])
    expect(report.state).toBe('rotating')

    const after = (await tokenOf(await session('bob', NEW)))!
    expect(after.split('.')[0]).not.toBe(before.split('.')[0])
    expect(await check(after)).toBe('accepted')
  })

  it('works when nothing asks Convex anything until the rotation is over', async () => {
    const check = convex()
    const ada = await session('ada')
    expect(await check((await tokenOf(ada))!)).toBe('accepted')
    await rotate({}, async () => {})
    const [first, second] = await Promise.all([tokenOf(ada), tokenOf(await session('bob', NEW))])
    expect([await check(first!), await check(second!)]).toEqual(['accepted', 'accepted'])
  })

  it('--retire stops the old key at once, and whoever signs in again gets in', async () => {
    const check = convex()
    const ada = await session('ada')
    const leaked = (await tokenOf(ada))!
    expect(await check(leaked)).toBe('accepted')

    await rotate({ retire: true }, async (step) => {
      const token = await tokenOf(ada)
      if (token) expect(await check(token), `${step}: a new token`).toBe('accepted')
    })
    expect(await check(leaked)).toBe('refused')
    expect(await tokenOf(ada)).toBeNull()
    expect(await check((await tokenOf(await session('bob', NEW)))!)).toBe('accepted')
  })

  it('publishes a key for session tokens though the new secret has one of another algorithm', async () => {
    const check = convex()
    const ada = await session('ada')
    vi.stubEnv('AUTH_SECRET', `1798174000:${NEW},0:${OLD}`)
    await create('jwks', { publicKey: '{"kty":"OKP","crv":"Ed25519","x":"AA"}', privateKey: JSON.stringify('$ba$1798174000$other'), alg: 'EdDSA', createdAt: Date.now() })
    // Convex reads the new address first, before any token is signed.
    expect(await check('eyJraWQiOiJub25lIn0.e30.AA')).toBe('refused')
    expect(await check((await tokenOf(ada))!)).toBe('accepted')
  })

  it('a rotation recovers sign-in after AUTH_SECRET was replaced by hand', async () => {
    const check = convex()
    expect(await check((await tokenOf(await session('ada')))!)).toBe('accepted')
    // Another plain secret: nothing can decrypt the key any more.
    const replaced = 'a-secret-pasted-over-the-first-0123456789ab'
    vi.stubEnv('AUTH_SECRET', replaced)
    expect(await tokenOf(await session('bob', replaced))).toBeNull()

    await rotate({}, async () => {})
    expect(await check((await tokenOf(await session('cyd', NEW)))!)).toBe('accepted')
  })
})
