import { backendEnvironment, isSandboxAddress } from '../core/delivery.js'
import { type Stage, isLive } from '../core/environment.js'
import { logBackend } from '../core/log.js'
import { authSecrets, keyedHash, liveSecrets } from '../core/secrets.js'
import { sha256Hex } from '../core/tokens.js'
import type { BillingContext } from './context.js'
import type { BillingCredits } from './credits.js'
import type { BillingFreePlan, QueueCtx, WelcomeGrant } from './free-plan.js'
import type { RunWriteCtx } from './types/base.js'

// Welcome credits (`credits: { meter, units, once: true }` on the free
// plan): granted once per person, as the first workspace of an owner (or an
// account, with `billTo: 'user'`) first starts on the free plan, as soon as
// the reverse trial begins, not when it ends. The person is their address,
// tags and dots taken out, kept for a year as a hash under the auth secret,
// so nobody can look an address up in it: a second workspace of the same
// owner, or an account made again, gets none.
// The grant is the credit ledger's, keyed `welcome:<entityId>`, and the
// ledger takes a key once: a retried grant, or a second start that raced the
// first, gives nothing more. No billing provider is asked, so an app with
// none connected grants them too. It runs on the free plan's workpool, apart
// from the start, so one that fails is retried alone.

/**
 * The plus tag and the dots taken out of an address's local part, lower-cased:
 * the person a reverse trial and welcome credits are counted by, so
 * `ana+2@example.com` and `a.na@example.com` are the address that already
 * had them. Outside production (`BACKEND_ENVIRONMENT` anything but
 * `production`, or unset), the email provider's sandbox addresses are kept
 * whole, tag and all: every `delivered+<label>@resend.dev` is a person of
 * its own, as the playground's identities and a test's are, where the rule
 * would make them all one. Production keeps the rule for them too.
 */
export function trialAddress(email: string, environment: Stage | undefined = backendEnvironment()): string {
  const address = email.trim().toLowerCase()
  if (!isLive(environment) && isSandboxAddress(address)) return address
  const [local = '', domain = ''] = address.split('@')
  return `${local.split('+')[0]!.replaceAll('.', '')}@${domain}`
}

/** The credit ledger's key of an entity's welcome credits: one per entity, ever. */
export function welcomeKey(entityId: string): string {
  return `welcome:${entityId}`
}

/** The welcome credits of one billing instance: claimed per person, queued after the first start, granted on the workpool. */
export function createWelcomeCredits(
  { catalogIds, entityDeleting, cache }: Pick<BillingContext, 'catalogIds' | 'entityDeleting' | 'cache'>,
  { refund }: Pick<BillingCredits, 'refund'>,
  freePlan: Pick<BillingFreePlan, 'queueWelcome'>,
) {
  const grant = catalogIds?.welcome

  /**
   * Queue an entity's welcome credits for its owner, when the catalog grants
   * some and the owner's address has none yet (another entity of theirs
   * took them): the claim is the person's one grant, and is refused for an
   * entity an erasure is deleting. Never fails the start it follows: a claim
   * or a queue that refuses is logged.
   */
  const queue = async (ctx: RunWriteCtx, entityId: string, owner: { userId: string, email: string }): Promise<void> => {
    // An owner with no address is no person to count once, as the reverse trial skips one.
    if (!grant || !owner.email) return
    try {
      // Under every live secret, so a grant made before a rotation is still found after it, and as an old grant was kept, hashed without one: a grant is remembered for a year.
      const person = trialAddress(owner.email)
      const [address, ...previous] = await Promise.all(liveSecrets(authSecrets()).map(secret => keyedHash(secret, `welcome:${person}`)))
      if (!address) throw new Error('[nuxt-backend] Welcome credits need AUTH_SECRET: the address they went to is kept under it.')
      if (!await ctx.runMutation(cache.claimWelcome, { address, previous: [...previous, await sha256Hex(person)], entityId })) return
      await freePlan.queueWelcome(ctx as QueueCtx, entityId)
    }
    catch (error) {
      logBackend('error', 'billing.welcome_credits_unqueued', 'A new billing entity started on the free plan, but its welcome credits could not be queued.', error)
    }
  }

  /**
   * Grant an entity's welcome credits on the ledger, which writes the
   * balance with the grant: nothing is left to read back. One that fails
   * throws, for the workpool to retry.
   */
  const run = async (ctx: RunWriteCtx, entityId: string): Promise<WelcomeGrant> => {
    if (!grant) return 'none'
    if (await entityDeleting(ctx, entityId)) return 'gone'
    const fresh = await refund(ctx, { userId: entityId, meter: grant.meter, value: grant.units, externalId: welcomeKey(entityId) })
    return fresh ? 'granted' : 'granted_before'
  }

  return { queue, run }
}
