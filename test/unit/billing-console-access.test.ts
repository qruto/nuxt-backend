import { describe, expect, it, vi } from 'vitest'
import { getBackendError } from '#hub/errors'
import type { BillingComponents, SetupBillingConfig } from '../../src/convex/billing/types/setup'
import { setupBilling } from '#hub/billing'

// `getAdminBilling` serves every billing entity's save offers, withdrawals
// and renewal consent proofs, so it is an `admin` function: the one
// administrator check, by the list `admin` names (`adminRoles`,
// `adminUserIds`), the account's role read fresh from the user table, never
// from the token, and in person. Anyone else is refused in words, as every
// administrator's read is: the console reads `forbidden` from its error.

const lifecycleConsole = 'ref:subscriptions.lifecycleConsole'

const components = {
  polar: { lib: { insertCustomer: 'ref:insertCustomer' } },
  backend: {
    // The auth tables' adapter: the fresh member and role reads.
    adapter: { findOne: 'ref:findOne' },
    billing: {},
    gifts: {},
    subscriptions: { lifecycleConsole },
    webhooks: { record: 'ref:webhooks.record', settle: 'ref:webhooks.settle', listRecent: 'ref:webhooks.listRecent' },
  },
} as unknown as BillingComponents

const empty = { saveOffers: [], withdrawals: [], consents: [] }

const member = { subject: 'u1', email: 'member@example.com', sessionId: 's1' }
const admin = { ...member, role: 'admin' }

/** The account as the user table holds it now: by default, as its token says. */
type Stored = { role?: string, banned?: boolean } | null

function read(claims: Record<string, unknown> | null, config: Partial<SetupBillingConfig> = {}, args: { entityId?: string } = {}, stored: Stored = claims as Stored) {
  const billing = setupBilling(components, { email: { sendTemplate: async () => null }, ...config } as SetupBillingConfig)
  const ctx = {
    auth: { getUserIdentity: vi.fn(async () => claims) },
    runQuery: vi.fn(async (ref: unknown, args?: unknown) => ref === lifecycleConsole ? empty : ref === 'ref:findOne' ? (args as { model: string }).model === 'session' ? { userId: 'u1' } : stored : null),
  }
  const handler = (billing.api.getAdminBilling as unknown as { _handler: (ctx: unknown, args: unknown) => Promise<unknown> })._handler
  return { ctx, result: handler(ctx, args) }
}

describe('getAdminBilling: for administrators', () => {
  const refusal = async (result: Promise<unknown>) => getBackendError(await result.then(() => null, (error: unknown) => error))

  it('asks a signed-out caller to sign in, without reading the records', async () => {
    const { ctx, result } = read(null)

    expect(await refusal(result)).toMatchObject({ code: 'unauthenticated' })
    expect(ctx.runQuery).not.toHaveBeenCalledWith(lifecycleConsole, expect.anything())
  })

  it.each([
    ['no role', member, {}],
    ['the plain user role', { ...member, role: 'user' }, { role: 'user' }],
    ['a role that only contains the word', { ...member, role: 'administrator' }, { role: 'administrator' }],
    // A token minted before the demotion or the ban still says admin until it expires.
    ['the admin role in a token, on an account demoted since', admin, { role: 'user' }],
    ['the admin role on a banned account', admin, { role: 'admin', banned: true }],
    ['the admin role in a token, on an account deleted since', admin, null, { code: 'unauthenticated' }],
  ])('refuses a signed-in member with %s, the role read fresh', async (_, claims, stored, refused: object = { code: 'forbidden', data: { reason: 'admin_only' } }) => {
    const { ctx, result } = read(claims, {}, {}, stored)

    expect(await refusal(result)).toMatchObject(refused)
    expect(ctx.runQuery).toHaveBeenCalledWith('ref:findOne', { model: 'user', where: [{ field: '_id', value: 'u1' }] })
    expect(ctx.runQuery).not.toHaveBeenCalledWith(lifecycleConsole, expect.anything())
  })

  it('serves an admin one billing entity\'s records', async () => {
    const { ctx, result } = read(admin, {}, { entityId: 'org_1' })

    await expect(result).resolves.toEqual(empty)
    expect(ctx.runQuery).toHaveBeenCalledWith(lifecycleConsole, { entityId: 'org_1' })
  })

  it('reads a comma-separated role, as the admin plugin stores it', async () => {
    await expect(read(member, {}, {}, { role: 'user, admin' }).result).resolves.toEqual(empty)
  })

  it('serves an admin promoted since their token was minted', async () => {
    await expect(read(member, {}, {}, { role: 'admin' }).result).resolves.toEqual(empty)
  })

  it('refuses an administrator\'s visit to someone\'s account: the console is for the administrator in person', async () => {
    expect(await refusal(read({ ...admin, impersonatedBy: 'admin-2' }).result)).toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
  })

  it('refuses 0.6\'s own gate when billing is set up, so no one runs on a gate that no longer holds', () => {
    expect(() => read(admin, { requireAdmin: async () => {} } as Partial<SetupBillingConfig>)).toThrow(/requireAdmin` is gone in 0\.7\.0.*adminRoles, adminUserIds/)
  })

  it('takes the one administrators list: the roles and the accounts `admin` names', async () => {
    // The roles: `finance` is an administrator here, and `admin` is not.
    await expect(read({ ...member, role: 'finance' }, { adminRoles: ['finance'] }, {}, { role: 'finance' }).result).resolves.toEqual(empty)
    expect(await refusal(read(admin, { adminRoles: ['finance'] }).result)).toMatchObject({ code: 'forbidden', data: { reason: 'admin_only' } })
    // An account named by id, whatever its role.
    await expect(read(member, { adminUserIds: ['u1'] }, {}, { role: 'user' }).result).resolves.toEqual(empty)
  })
})
