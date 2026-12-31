import { describe, expect, it, vi } from 'vitest'
import { effectScope, shallowRef } from 'vue'
import { useActiveWorkspace } from '../../src/runtime/auth/utils/active-workspace'

// What the backend token does when the session's active workspace is another
// than the one this tab's token names.

/** One signed-in client followed by two components. */
function follow() {
  const row = (id: string, userId: string, activeOrganizationId: string | null) => ({ data: { session: { id, userId, activeOrganizationId } } })
  const session = shallowRef<unknown>(row('s1', 'ada', 'team'))
  const auth = { client: {}, session } as unknown as Parameters<typeof useActiveWorkspace>[0]
  const refreshClaim = vi.fn(async () => {})
  const movedTo = effectScope().run(() => {
    useActiveWorkspace(auth, refreshClaim)
    return useActiveWorkspace(auth, refreshClaim)
  })!
  const now = (...args: Parameters<typeof row>) => {
    session.value = row(...args)
  }
  return { refreshClaim, movedTo, now }
}

describe('the active workspace', () => {
  it('takes a new token, once, when another tab switched it', () => {
    const { refreshClaim, now } = follow()
    now('s1', 'ada', 'personal')
    expect(refreshClaim).toHaveBeenCalledOnce()
  })

  it('takes none for a session that took this one\'s place: it brings its own', () => {
    const { refreshClaim, now } = follow()
    now('s2', 'ada', 'personal')
    expect(refreshClaim).not.toHaveBeenCalled()
  })

  it('takes none when nothing moved, when the switch was made here, and when another account signed in', () => {
    const { refreshClaim, movedTo, now } = follow()
    now('s2', 'ada', 'team')
    movedTo('other')
    now('s2', 'ada', 'other')
    now('s3', 'bob', 'bobs')
    expect(refreshClaim).not.toHaveBeenCalled()
  })
})
