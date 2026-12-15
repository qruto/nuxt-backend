import type { PropertyValidators } from 'convex/values'
import { PersistentTextStreaming } from '@convex-dev/persistent-text-streaming'
import type { BillingDomain } from '../billing/types/surface.js'
import type { AiComponents, AiRateLimiter, MeteredStreamOptions, SetupAiConfig } from './config.js'
import { costRecorder, type RecordCost, type SpendLimitArgs } from './costs.js'
import { type ModelRouting, requireModelId, routingOf } from './models.js'
import { createModeration, type FlagRefs, type ModerationDomain } from './moderation.js'
import { backendEnvironment } from '../core/delivery.js'
import { DEFAULT_ADMIN_ROLES } from '../core/constants.js'
import { backendError } from '../core/errors.js'
import type { Administrators } from '../core/policy.js'
import { packagedBuilders, type PackagedBuilders } from '../core/packaged.js'
import { type PauseCheck, pauseCheck, refusePaused } from '../flags/pauses.js'

/**
 * How long an abandoned stream may hold its reservation before the scheduled
 * auto-release hands the credits back. Deliberately under the component's
 * 10-minute `PENDING_SPEND_TTL_MS`: past the TTL the reservation is pruned
 * without re-crediting (only a provider sync restores it), so the release has
 * to land while the entry is still live.
 */
const DEFAULT_STREAM_TIMEOUT_MS = 5 * 60 * 1000

/**
 * What the metering and streaming modules share, resolved once per AI domain
 * call: the configuration, the billing and rate-limiter instances it composes,
 * the streaming client and component handles, and the registry the HTTP
 * dispatcher routes streams by.
 */
export interface AiContext {
  config: SetupAiConfig
  billing: BillingDomain
  rateLimiter: AiRateLimiter | undefined
  pts: PersistentTextStreaming
  requests: AiComponents['backend']['ai']
  cache: AiComponents['backend']['billing']
  /** The pause_ai kill switch, read on every metered call. */
  paused: PauseCheck
  /**
   * Refuse a model call the app may not make now: on a `sandbox` deployment
   * without a `spendLimit` (`not_ready`, reason `no_budget`), and while
   * `pause_ai` is on (`unavailable`, reason `ai_paused`).
   */
  refuseAi: (ctx: Parameters<PauseCheck>[0]) => Promise<void>
  corsOrigin: string
  streamTimeout: number | false
  streamRegistry: Map<string, MeteredStreamOptions<PropertyValidators, unknown>>
  /** The safety classifier's check (`defineBackend({ ai: { moderation } })`). */
  moderation: ModerationDomain
  /** Record what a run's model calls cost, against who made it: the Costs tab and the AI spend alert read it. */
  recordCost: RecordCost
  /** The app's `spendLimit`, as each record of a cost hands it to the component. */
  spendLimit: () => Promise<SpendLimitArgs>
  /** Who counts as an administrator: the `admin` key's `adminRoles` and `adminUserIds`. */
  administrators: Administrators
  /**
   * The package's builder, over these administrators and this limiter: the
   * app's chats, stores, streams, metered actions and job queue are built
   * by it, each with its policy and its return validator.
   */
  fn: PackagedBuilders
  /** The gateways a `provider/model` id goes through, in order, and the region its calls are pinned to (the `ai.gateway` and `ai.inferenceRegion` keys). */
  routing: ModelRouting
}

/** Each AI domain's context, for the job queue built on it (`backend.ai.defineQueue({ ai })`). */
export const AI_CONTEXTS = new WeakMap<object, AiContext>()

export function createAiContext(components: AiComponents, config: SetupAiConfig): AiContext {
  const { billing, rateLimiter } = config
  // Only `ai.stream` calls it, and an app that defines one mounts it: the CLI and `doctor` see to that.
  const pts = new PersistentTextStreaming(components.persistentTextStreaming!)
  const requests = components.backend.ai
  const cache = components.backend.billing
  const corsOrigin = config.cors?.origin
    ?? (typeof process !== 'undefined' ? process.env.SITE_URL : undefined)
    ?? '*'
  const streamTimeout = config.streamTimeout ?? DEFAULT_STREAM_TIMEOUT_MS

  const streamRegistry = new Map<string, MeteredStreamOptions<PropertyValidators, unknown>>()

  requireModelId(config.model, 'defineBackend({ ai })')
  if (config.inferenceRegion !== undefined && config.inferenceRegion !== 'eu') {
    throw new Error(`[nuxt-backend] defineBackend({ ai: { inferenceRegion } }): '${String(config.inferenceRegion)}' is no region the gateway pins; use 'eu'.`)
  }
  const routing = routingOf(config)
  const usdPerDay = config.spendLimit?.usdPerDay
  if (config.spendLimit !== undefined && !(typeof usdPerDay === 'number' && Number.isFinite(usdPerDay) && usdPerDay > 0)) {
    throw new TypeError(`[nuxt-backend] defineBackend({ ai: { spendLimit } }): \`usdPerDay\` is the most the app may spend on AI in a UTC day, in US dollars above 0, not ${String(usdPerDay)}.`)
  }
  if (config.budget && !rateLimiter) {
    throw new Error('[nuxt-backend] defineBackend({ ai: { budget } }) needs a `rateLimiter` — the budget is a fixed window on it, not a table of its own.')
  }

  // The component's storage, where an upload not yet claimed waits for the check.
  const storage = (components.backend as unknown as { storage?: Parameters<typeof createModeration>[1] }).storage
  const spendLimit: AiContext['spendLimit'] = async () => {
    if (usdPerDay === undefined) return {}
    const forward = await config.audit?.forward?.()
    return { spendLimitUsd: usdPerDay, ...(forward ? { forward } : {}) }
  }
  const recordCost = costRecorder(components.backend.costs, spendLimit)
  const moderation = createModeration({ moderation: config.moderation, routing }, storage, recordCost, (components.backend as unknown as { moderation?: FlagRefs }).moderation)

  const paused = pauseCheck(components.backend)
  const refuseAi: AiContext['refuseAi'] = async (ctx) => {
    // A public demo pays for every call anyone makes: it makes none without a ceiling.
    if (usdPerDay === undefined && backendEnvironment() === 'sandbox') {
      throw backendError('not_ready', { reason: 'no_budget' }, '[nuxt-backend] AI is off on this sandbox deployment: it needs `defineBackend({ ai: { spendLimit: { usdPerDay } } })` before a public demo makes model calls.')
    }
    await refusePaused(paused, ctx, 'ai')
  }

  const administrators: Administrators = { roles: config.adminRoles ?? DEFAULT_ADMIN_ROLES, userIds: config.adminUserIds ?? [] }
  // The builders touch no auth table until the first call: the AI domain itself reads none.
  const fn = packagedBuilders({ components: components as never, administrators, rateLimiter: rateLimiter as never })
  return { config, billing, rateLimiter, pts, requests, cache, paused, refuseAi, corsOrigin, streamTimeout, streamRegistry, moderation, recordCost, spendLimit, routing, administrators, fn }
}
