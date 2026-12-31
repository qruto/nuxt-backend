import { describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, ref } from 'vue'
import { useAccountReads } from '../../src/runtime/auth/utils/account-reads'

// A client's shared reads belong to the account signed in: read again when
// another one signs in, once however many components read, and shown to
// nobody in between.

/** A sign-in as `useAuthSession` has it: `undefined` while the session loads, `null` signed out, else the account's id. */
function signIn(initial: string | null | undefined) {
  const account = ref(initial)
  const auth = {
    client: {},
    isLoading: computed(() => account.value === undefined),
    isAuthenticated: computed(() => typeof account.value === 'string'),
    user: computed(() => (typeof account.value === 'string' ? { id: account.value } : null)),
  }
  return { account, auth: auth as unknown as Parameters<typeof useAccountReads>[0] }
}

/** A read that answers when told to. */
function pendingRead() {
  const answers: Array<() => void> = []
  const refetch = vi.fn(() => new Promise<void>(resolve => answers.push(resolve)))
  return { refetch, answer: async () => {
    answers.splice(0).forEach(resolve => resolve())
    await nextTick()
    await nextTick()
  } }
}

const scope = effectScope()
/** Whether a component is shown nothing of what a read holds. */
function reads(auth: Parameters<typeof useAccountReads>[0], refetch: () => Promise<unknown>, read: { data: string, error?: unknown } = { data: 'held' }) {
  const { own } = scope.run(() => useAccountReads(auth, refetch))!
  return () => own(read) === null
}

describe('useAccountReads', () => {
  it('leaves the first account\'s own reads alone', async () => {
    const { account, auth } = signIn(undefined)
    const { refetch } = pendingRead()
    const isOthers = reads(auth, refetch)
    account.value = 'ada'
    expect(isOthers()).toBe(false)
    expect(refetch).not.toHaveBeenCalled()
  })

  it('leaves the reads of the first sign-in alone on a page that was mounted signed out', () => {
    const { account, auth } = signIn(null)
    const { refetch } = pendingRead()
    const isOthers = reads(auth, refetch)
    expect(isOthers()).toBe(true)
    account.value = 'ada'
    expect(isOthers()).toBe(false)
    expect(refetch).not.toHaveBeenCalled()
  })

  it('reads again for the next account, once for every component', async () => {
    const { account, auth } = signIn('ada')
    const { refetch, answer } = pendingRead()
    const [one, other] = [reads(auth, refetch), reads(auth, refetch)]
    account.value = null
    expect(one()).toBe(true)
    account.value = 'grace'
    expect(refetch).toHaveBeenCalledTimes(1)
    expect([one(), other()]).toEqual([true, true])
    await answer()
    expect([one(), other()]).toEqual([false, false])
  })

  it('shows the last person\'s answers to nobody, signed out or as someone else', async () => {
    const { account, auth } = signIn('ada')
    const { refetch, answer } = pendingRead()
    const isOthers = reads(auth, refetch)
    expect(isOthers()).toBe(false)
    account.value = null
    expect(isOthers()).toBe(true)
    account.value = 'grace'
    expect(isOthers()).toBe(true)
    // A third sign-in while Grace's are on their way: hers settle nothing.
    account.value = 'eve'
    expect(refetch).toHaveBeenCalledTimes(2)
    await answer()
    expect(isOthers()).toBe(false)
  })

  it('shows nobody what a failed read still holds of the last person', async () => {
    const { account, auth } = signIn('ada')
    const { refetch, answer } = pendingRead()
    const read: { data: string, error?: unknown } = { data: 'Ada\'s', error: null }
    const isOthers = reads(auth, refetch, read)
    // Her own data stays through a failure of a later read.
    read.error = new Error('offline')
    expect(isOthers()).toBe(false)
    account.value = 'grace'
    await answer()
    expect(isOthers()).toBe(true)
    // Read again, it is Grace's.
    read.error = null
    expect(isOthers()).toBe(false)
  })

  it('keeps the answers while the same session loads again', async () => {
    const { account, auth } = signIn('ada')
    const { refetch } = pendingRead()
    const isOthers = reads(auth, refetch)
    account.value = undefined
    expect(isOthers()).toBe(false)
    account.value = 'ada'
    expect(refetch).not.toHaveBeenCalled()
  })
})
