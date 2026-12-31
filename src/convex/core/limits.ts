import type { RegisteredQuery } from 'convex/server'
import { type Infer, v } from 'convex/values'
import { calculateRateLimit, type RateLimitConfig, type RateLimiter } from '@convex-dev/rate-limiter'
import type { BillingDomain } from '../billing/types/surface.js'
import type { AuthorizationComponents } from './authorization.js'
import { backendError, getBackendError } from './errors.js'
import { callerId, packagedBuilders } from './packaged.js'
import { DEFAULT_LIMITS } from './rate-limit.js'

// How much of a rate limit the caller has left, for the page: `useRateLimit`
// reads it ahead of a call, so a button waits a limit out instead of being
// refused. The page names the limit and never whose: the key is the caller's
// account or the billing entity they act for, worked out here.

/** One limit as it stands for the caller, as `getRateLimit` answers it. */
const vRateLimitState = v.object({
  kind: v.union(v.literal('token bucket'), v.literal('fixed window')),
  /** Calls it gives back per `period`. */
  rate: v.number(),
  /** How long `rate` calls take to come back, in milliseconds. */
  period: v.number(),
  /** The most calls it lets through at once. */
  capacity: v.number(),
  /** What was left at `ts`; below zero once more was spent than there was. */
  value: v.number(),
  /** When `value` was counted, epoch ms on the backend's clock. */
  ts: v.number(),
  /** The backend's clock when it answered, epoch ms, so a page whose clock is off counts right. */
  now: v.number(),
})

/** One limit as it stands for the caller. */
export type RateLimitState = Infer<typeof vRateLimitState>

/** The public function `backend/backend.ts` deploys. */
export interface LimitsApi {
  /** What the caller has left of one limit, by its name in `limits`. `null` for nobody signed in; refused (`invalid_input`) for a name that is no limit, and for one that is not counted per account. */
  getRateLimit: RegisteredQuery<'public', { name: string }, Promise<RateLimitState | null>>
}

/**
 * The package's limits counted by an address, an API key or a workspace, not
 * by the caller: read by an account they would always look untouched.
 */
const NOT_BY_ACCOUNT: ReadonlySet<string> = new Set<keyof typeof DEFAULT_LIMITS>(['emailOtp', 'emailOtpClient', 'emailOtpAttempt', 'passkeySignIn', 'waitlistJoin', 'inboundMail', 'inboundMailRecipient', 'apiKey', 'apiWorkspace', 'apiKeyCreate', 'cancellation'])

/** Why a name is no limit a page can read, for whoever wrote it; `undefined` for one it can. */
function unreadable(name: string, names: ReadonlySet<string>): string | undefined {
  if (!names.has(name)) return `there is no limit named ${JSON.stringify(name)}. Add it to \`limits\` in defineBackend.`
  if (!Object.hasOwn(DEFAULT_LIMITS, name)) return undefined
  if (name.endsWith('Global')) return `\`${name}\` is one ceiling for the whole app, and how close it is to closing is not for a page to tell.`
  if (NOT_BY_ACCOUNT.has(name)) return `\`${name}\` counts per address, API key or workspace, not per account, so the caller has none of it to read.`
  return undefined
}

export interface SetupLimitsOptions {
  /** The backend's one rate limiter. */
  limiter: RateLimiter<Record<string, RateLimitConfig>>
  /** Every limit it holds: the package's and the app's `limits`. */
  names: readonly string[]
  /** The app's billing: a metered call counts per billing entity, which is the workspace where that pays. */
  billing?: Pick<BillingDomain, 'requireEntity'>
}

/**
 * The read behind `useRateLimit`.
 *
 * @internal
 */
export function setupLimits(components: AuthorizationComponents, options: SetupLimitsOptions): { api: LimitsApi } {
  const { limiter, billing } = options
  const fn = packagedBuilders({ components })
  const names = new Set(options.names)

  /** The billing entity the caller acts for, or nobody: without billing, or for a caller it refuses. */
  async function payerId(ctx: Parameters<BillingDomain['requireEntity']>[0]): Promise<string | undefined> {
    try {
      return (await billing?.requireEntity(ctx, { access: 'member' }))?.id
    }
    catch (error) {
      if (getBackendError(error)) return undefined
      throw error
    }
  }

  const getRateLimit = fn.query('getRateLimit', {
    policy: { access: 'user' },
    args: { name: v.string() },
    returns: v.union(vRateLimitState, v.null()),
    handler: async (ctx, { name }): Promise<RateLimitState> => {
      const refusal = unreadable(name, names)
      if (refusal) throw backendError('invalid_input', { field: 'name' }, `[nuxt-backend] getRateLimit: ${refusal}`)
      const now = Date.now()
      // A write counts per account and a metered call per billing entity. A
      // limit is spent under one of the two, so the other is untouched: the
      // one with less left is the answer, whichever function spends it.
      const keys = new Set([await callerId(ctx), await payerId(ctx as never)].filter(key => key !== undefined))
      const states = await Promise.all([...keys].map(async (key): Promise<RateLimitState> => {
        const { value, ts, config } = await limiter.getValue(ctx, name, { key })
        return { kind: config.kind, rate: config.rate, period: config.period, capacity: config.capacity ?? config.rate, value, ts, now }
      }))
      const left = (state: RateLimitState): number => calculateRateLimit(state, state, now).value
      return states.reduce((tightest, state) => (left(state) < left(tightest) ? state : tightest))
    },
  })

  return { api: { getRateLimit } }
}
