import type { DatabaseHooks } from './hooks.js'
import { type RequestCarrier, requestKey } from './request-session.js'
import { hookAdapter } from './runtime.js'
import { FIRST_FACTOR_ROUTES } from './two-factor.js'

// Better Auth opens a session for a sign-in code, then its two-factor step
// ends it again when the account has an authenticator app and this browser
// is not a trusted one. What tells of a sign-in (the activity trail, the
// new-device alert) waits for that step's answer, so it never tells of a
// sign-in that still lacks the app's code.

/** What waits for a request's second step, by the request; once the step answered, whether the session stands. */
const requests = new WeakMap<object, { waiting: Array<() => Promise<unknown>>, stands?: boolean }>()

function entryOf(key: object) {
  let entry = requests.get(key)
  if (!entry) requests.set(key, entry = { waiting: [] })
  return entry
}

/** Whether an account has an authenticator app turned on. */
async function hasApp(hookCtx: unknown, userId: unknown): Promise<boolean> {
  const user = await hookAdapter(hookCtx)?.findOne({ model: 'user', where: [{ field: 'id', value: userId as string }] }) as { twoFactorEnabled?: boolean | null } | null | undefined
  return user?.twoFactorEnabled === true
}

/**
 * The hooks that run once a session is created, held until the second step
 * answered ({@link settleSecondStep}) where one may follow: run then when
 * the session stands (a trusted browser), dropped when it was ended. The
 * session that takes a recovery's place once a passkey is saved is that
 * same sign-in, told of already.
 *
 * @internal
 */
export function afterSecondStep(hooks: DatabaseHooks | undefined): DatabaseHooks | undefined {
  const created = hooks?.session?.create?.after
  if (!created) return hooks
  return {
    ...hooks,
    session: {
      ...hooks.session,
      create: {
        ...hooks.session?.create,
        after: async (session, hookCtx) => {
          if (session.passkeyRecovery === false) return
          const carrier = (hookCtx ?? {}) as RequestCarrier
          const key = requestKey(carrier)
          if (!key || !FIRST_FACTOR_ROUTES.has(carrier.path ?? '') || !await hasApp(hookCtx, session.userId)) return created(session, hookCtx)
          const entry = entryOf(key)
          // Better Auth may run this once the request is done: the step answered already.
          if (entry.stands === undefined) entry.waiting.push(async () => created(session, hookCtx))
          else if (entry.stands) await created(session, hookCtx)
        },
      },
    },
  }
}

/**
 * The second step answered: `stands` says whether the session the code
 * opened is still there.
 *
 * @internal
 */
export async function settleSecondStep(carrier: RequestCarrier, stands: boolean): Promise<void> {
  const key = requestKey(carrier)
  if (!key) return
  const entry = entryOf(key)
  entry.stands = stands
  for (const run of entry.waiting.splice(0)) if (stands) await run()
}
