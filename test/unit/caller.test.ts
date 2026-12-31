import type { UserIdentity } from 'convex/server'
import { describe, expect, it, vi } from 'vitest'
import { actingAs, callerIdOf, callerOf, identityOf, programOf, type ProgramCaller } from '../../src/convex/core/caller'

// Who a function runs for (core/caller.ts): a person by their token, or a
// workspace's API key, which has none.

const ADA = { subject: 'user_ada', issuer: 'https://app.test', tokenIdentifier: 'https://app.test|user_ada' } as UserIdentity
const KEY: ProgramCaller = {
  kind: 'key',
  id: 'key_1',
  name: 'Zapier',
  workspace: { id: 'org_1', slug: 'acme', name: 'Acme' },
  permissions: ['strips:write'],
  userId: 'user_ada',
}

describe('callerOf', () => {
  it('answers the person the token names', async () => {
    const ctx = { auth: { getUserIdentity: async () => ADA } }
    expect(await callerOf(ctx)).toEqual({ kind: 'person', identity: ADA })
    expect(await identityOf(ctx)).toBe(ADA)
    expect(programOf(ctx)).toBeUndefined()
  })

  it('answers nobody with no token, and for a ctx with no auth', async () => {
    expect(await callerOf({ auth: { getUserIdentity: async () => null } })).toBeNull()
    expect(await callerOf({})).toBeNull()
    expect(await identityOf({})).toBeNull()
  })
})

describe('callerIdOf', () => {
  it('names a person by their account, a key by its own id, and nobody by nothing', async () => {
    const ctx = { auth: { getUserIdentity: async () => ADA } }
    expect(await callerIdOf(ctx)).toBe(ADA.subject)
    expect(await callerIdOf(actingAs(ctx, KEY))).toBe(`key:${KEY.id}`)
    expect(await callerIdOf({})).toBeUndefined()
  })
})

describe('actingAs', () => {
  it('runs the call as the key with nobody signed in, and never asks the token', async () => {
    const getUserIdentity = vi.fn(async () => ADA)
    const outer = { auth: { getUserIdentity }, db: 'db' }
    const ctx = actingAs(outer, KEY)
    expect(await callerOf(ctx)).toBe(KEY)
    expect(await identityOf(ctx)).toBeNull()
    expect(ctx.db).toBe('db')
    expect(getUserIdentity).not.toHaveBeenCalled()
    // The call it was made from keeps its own caller.
    expect(await identityOf(outer)).toBe(ADA)
  })

  it('stays with a ctx a wrapper spreads, as triggers and a custom ctx do', async () => {
    const wrapped = { ...actingAs({ auth: { getUserIdentity: async () => ADA } }, KEY), db: 'wrapped' }
    expect(await callerOf(wrapped)).toBe(KEY)
    expect(await identityOf(wrapped)).toBeNull()
  })
})
