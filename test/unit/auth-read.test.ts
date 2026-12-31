import { describe, expect, it, vi } from 'vitest'
import { computed, effectScope, ref, shallowRef } from 'vue'
import { useAuthRead } from '../../src/runtime/auth/utils/auth-read'

// An account's reads run for somebody signed in and for nobody else: a
// visitor's page would call the server for a refusal, and load the auth client.

type Auth = Parameters<typeof useAuthRead>[0]
const answer = (data: string | null) => ({ data, error: null, isPending: data === null, isRefetching: false, refetch: async () => {} })

/** A sign-in (`undefined` while the session loads), and the client's read, which counts who asks for it. */
function signIn(initial: boolean | undefined) {
  const signedIn = ref(initial)
  const store = shallowRef(answer(null))
  const useListOrganizations = vi.fn(() => store)
  const auth = { client: { useListOrganizations }, isLoading: computed(() => signedIn.value === undefined), isAuthenticated: computed(() => signedIn.value === true) }
  const scope = effectScope()
  const read = scope.run(() => useAuthRead(auth as unknown as Auth, 'useListOrganizations'))!
  return { signedIn, store, useListOrganizations, read, scope }
}

describe('useAuthRead', () => {
  it('asks nothing for a visitor, and settles with nothing', () => {
    const { signedIn, useListOrganizations, read } = signIn(undefined)
    expect(read.value).toMatchObject({ data: null, isPending: true })
    signedIn.value = false
    expect(read.value).toMatchObject({ data: null, error: null, isPending: false })
    expect(useListOrganizations).not.toHaveBeenCalled()
  })

  it('runs once somebody signs in, and follows the client\'s answers until the component is gone', () => {
    const { signedIn, store, useListOrganizations, read, scope } = signIn(false)
    signedIn.value = true
    expect(read.value).toMatchObject({ isPending: true })
    store.value = answer('Acme')
    expect(read.value).toMatchObject({ data: 'Acme', isPending: false })
    signedIn.value = false
    signedIn.value = true
    expect(useListOrganizations).toHaveBeenCalledOnce()
    scope.stop()
    store.value = answer('Globex')
    expect(read.value).toMatchObject({ data: 'Acme' })
  })
})
