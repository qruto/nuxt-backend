import { describe, expect, it } from 'vitest'
import { DEFAULT_BACKEND_PATHS, resolveBackendPaths } from '../../src/convex/core/paths'

// The paths a backend helper links with, read when the deployment evaluates
// backend.ts: a push stops on a value it cannot use.

describe('resolveBackendPaths', () => {
  it('fills each key the paths lack with its default', () => {
    expect(resolveBackendPaths({ login: '/sign-in' }, 'setupAuth')).toEqual({ ...DEFAULT_BACKEND_PATHS, login: '/sign-in' })
  })

  it('refuses 0.6\'s authRoute, which would leave the auth route at its default unseen, and names pages.auth', () => {
    const stale = { authRoute: '/auth' } as unknown as Parameters<typeof resolveBackendPaths>[0]
    expect(() => resolveBackendPaths(stale, 'setupAuth')).toThrow(/setupAuth: paths\.authRoute is 0\.6's key.*paths\.auth.*backend\.pages\.auth/)
  })

  it('drops any other key it does not know', () => {
    const extra = { login: '/sign-in', other: '/x' } as unknown as Parameters<typeof resolveBackendPaths>[0]
    expect(resolveBackendPaths(extra, 'setupAuth')).not.toHaveProperty('other')
  })
})
