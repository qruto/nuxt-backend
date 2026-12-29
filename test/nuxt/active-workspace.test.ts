import { describe, expect, it, vi } from 'vitest'
import { effectScope, shallowRef } from 'vue'
import { useActiveWorkspace } from '../../src/runtime/auth/utils/active-workspace'

// What the workspace reads and the backend token do when the session's
// active workspace is another than the one this tab holds.

/** One signed-in client followed by two components. */
function follow() {
  const row = (id: string, userId: string, activeOrganizationId: string | null) => ({ data: { session: { id, userId, activeOrganizationId } } })
  const session = shallowRef<unknown>(row('s1', 'ada', 'team'))
  const auth = { client: {}, session } as unknown as Parameters<typeof useActiveWorkspace>[0]
  const refetch = vi.fn(async () => {})
  const refreshClaim = vi.fn(async () => {})
  const movedTo = effectScope().run(() => {
    useActiveWorkspace(auth, { refetch, refreshClaim })
    return useActiveWorkspace(auth, { refetch, refreshClaim })
  })!
  const now = (...args: Parameters<typeof row>) => {
    session.value = row(...args)
  }
  return { refetch, refreshClaim, movedTo, now }
}

describe('the active workspace', () => {
  it('is read again with a new token, once, when another tab switched it', () => {
    const { refetch, refreshClaim, now } = follow()
    now('s1', 'ada', 'personal')
    expect(refetch).toHaveBeenCalledOnce()
    expect(refreshClaim).toHaveBeenCalledOnce()
  })

  it('is read again when a session that took this one\'s place opened in another: it brings its own token', () => {
    const { refetch, refreshClaim, now } = follow()
    now('s2', 'ada', 'personal')
    expect(refetch).toHaveBeenCalledOnce()
    expect(refreshClaim).not.toHaveBeenCalled()
  })

  it('is left alone when nothing moved, when the switch was made here, and when another account signed in', () => {
    const { refetch, refreshClaim, movedTo, now } = follow()
    now('s2', 'ada', 'team')
    movedTo('other')
    now('s2', 'ada', 'other')
    now('s3', 'bob', 'bobs')
    expect(refetch).not.toHaveBeenCalled()
    expect(refreshClaim).not.toHaveBeenCalled()
  })
})
