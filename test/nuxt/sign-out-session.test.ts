import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, type EffectScope } from 'vue'
import { createAuthClient } from 'better-auth/vue'

// Signing out over Better Auth's real client, whose session store reads the
// session again on its own time: a page that opens once `signOut()` resolves
// must not still read the person as signed in.

/** The auth server, as far as a sign-out asks: how long its session answer takes, and whether it fails. */
const server = { signedIn: true, delay: 0, fails: false }

function clientOf() {
  return createAuthClient({
    baseURL: 'https://app.test/api/auth',
    fetchOptions: {
      customFetchImpl: async (input, init) => {
        if (String(input).endsWith('/sign-out')) {
          server.signedIn = false
          return Response.json({ success: true })
        }
        const answer = server.signedIn ? { session: { id: 's1' }, user: { id: 'u1' } } : null
        await new Promise(resolve => setTimeout(resolve, server.delay))
        init?.signal?.throwIfAborted()
        return server.fails ? Response.json({ message: 'Down' }, { status: 500 }) : Response.json(answer)
      },
    },
  })
}

let client: ReturnType<typeof clientOf>
let scope: EffectScope

vi.mock('nuxt-convex-module/better-auth/client', () => ({
  useBetterAuth: () => {
    const session = client.useSession()
    return {
      client,
      session,
      user: computed(() => session.value.data?.user ?? null),
      isAuthenticated: computed(() => session.value.data !== null),
      isLoading: computed(() => session.value.isPending),
    }
  },
}))

const { useAuthSession } = await import('#hub/auth-session')

beforeEach(() => {
  Object.assign(server, { signedIn: true, delay: 0, fails: false })
  client = clientOf()
  scope = effectScope()
})
afterEach(() => scope.stop())

async function signedIn() {
  const auth = scope.run(() => useAuthSession())!
  await vi.waitFor(() => expect(auth.isAuthenticated.value).toBe(true))
  return auth
}

describe('signOut', () => {
  // Faster than the client's own refetch (10 ms after the answer), and slower.
  it.each([0, 40])('resolves once the session reads as signed out, an answer that takes %i ms', async (delay) => {
    const auth = await signedIn()
    server.delay = delay
    await auth.signOut()
    expect(auth.isAuthenticated.value).toBe(false)
  })

  it('resolves all the same when the session cannot be read again', async () => {
    const auth = await signedIn()
    Object.assign(server, { delay: 40, fails: true })
    await expect(auth.signOut()).resolves.toBeUndefined()
    expect(auth.error.value).toBeNull()
  })
})
