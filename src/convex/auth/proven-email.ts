import type { BetterAuthOptions } from 'better-auth'
import { authRefusal } from './refusals.js'
import { type AuthHookCtx, type RequestCarrier, requestKey, requestSession } from './request-session.js'
import { hookAdapter } from './runtime.js'

// What an account may hold before its address is proven. A sign-in code
// proves it as it makes the account, so only an app that turns passwords on
// has accounts whose address nobody answered for yet. Better Auth drops such
// an account's password, provider links and sessions when a code first proves
// the address; a passkey or an authenticator app would outlive that, so none
// is added before, and any there is goes with the rest.

type UserUpdateHooks = NonNullable<NonNullable<NonNullable<BetterAuthOptions['databaseHooks']>['user']>['update']>

/** The routes that add a way in, or a step to it, that outlives the account's sessions. */
const LASTING_ROUTES: ReadonlySet<string> = new Set(['/passkey/generate-register-options', '/passkey/verify-registration', '/passkey-only/set', '/two-factor/enable'])

/** Refuse a passkey or an authenticator app to an account whose address no code has proven. */
export async function assertProvenEmail(request: AuthHookCtx): Promise<void> {
  if (!LASTING_ROUTES.has(request.path)) return
  const session = await requestSession(request)
  if (session && session.user.emailVerified !== true) throw authRefusal('forbidden', { reason: 'email_unverified' })
}

/** The requests that just proved an account's address, from the write that says so to the one that follows it. */
const proving = new WeakSet<object>()

/** The route that proves the address an account has and writes it again beside the proof; every other write of an address moves the account to it. */
const VERIFY_ROUTE = '/email-otp/verify-email'

/** What stands for the request that proves an address with a code; nothing for an administrator's own edit, or a move to another address. */
function provingRequest(data: { email?: unknown, emailVerified?: unknown }, hookCtx: unknown): object | undefined {
  const request = hookCtx as RequestCarrier | null
  if (data.emailVerified !== true || !request || request.path?.startsWith('/admin/')) return undefined
  if (data.email !== undefined && request.path !== VERIFY_ROUTE) return undefined
  return requestKey(request)
}

/** The first proof of an account's address, by whichever route: its passkeys and its authenticator app are removed. */
export const FIRST_PROOF_HOOKS = {
  before: async (data, hookCtx) => {
    const request = provingRequest(data, hookCtx)
    if (!request) return undefined
    proving.add(request)
    return { data: { ...data, twoFactorEnabled: false, passkeyOnly: false, recoveryCodeHash: null } }
  },
  after: async (user, hookCtx) => {
    const request = hookCtx ? requestKey(hookCtx as RequestCarrier) : undefined
    const adapter = hookAdapter(hookCtx)
    if (!request || !adapter || !proving.delete(request)) return
    for (const model of ['passkey', 'twoFactor']) await adapter.deleteMany({ model, where: [{ field: 'userId', value: user.id }] })
  },
} satisfies UserUpdateHooks
