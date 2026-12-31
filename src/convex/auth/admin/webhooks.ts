import type { FunctionReference, RegisteredAction, RegisteredQuery } from 'convex/server'
import { v } from 'convex/values'
import type { Resend } from 'resend'
import { DEFAULT_ADMIN_ROLES } from '../../core/constants.js'
import { backendEnvironment, readEnv, requireProviderAdminEnvironment } from '../../core/delivery.js'
import { billingEnvironment, runsProviderAdminActions } from '../../core/environment.js'
import { backendError } from '../../core/errors.js'
import { logBackend } from '../../core/log.js'
import type { Administrators } from '../../core/policy.js'
import { packagedBuilders } from '../../core/packaged.js'
import { vWebhookDeliveryRow } from '../../components/backend/schema.js'
import { type Audit, setupAudit } from '../../events/index.js'
import { BILLING_CAPABILITIES, requireCapability } from '../../billing/providers/capabilities.js'
import { billingProviderName, createBillingProvider } from '../../billing/providers/index.js'
import { emailProvider } from '../../email/provider.js'
import { listAll } from '../../email/sync.js'
import type { LoggedDelivery, WebhookOutcome, WebhookService } from '../../core/webhook-guard.js'

// The webhook delivery log, for administrators: the log of both routes
// (`/billing/events`, `/email/events`) and a replay of any delivery
// through the provider's own redelivery, so it arrives signed at the same
// route, verified, deduplicated and logged like the first. The scaffold's
// `backend/backend.ts` re-exports both. Each is an administrator's, in
// person, the role read fresh; a replay is a write behind a recent sign-in, stamped on the delivery (`replayedAt`) and recorded on the
// activity trail (`webhook.replayed`).

/** One row of the delivery log, as an administrator reads it. */
export interface WebhookDelivery extends LoggedDelivery {
  /**
   * Whether `replayWebhook` can have it sent again: a verified delivery, of a
   * provider whose API does it (`capabilities.replay`; the email provider's
   * does), on a production or development deployment. Never one the package
   * read from the provider itself, such as a returned checkout's.
   */
  canReplay: boolean
}

/** What a replay answered: the provider took it, and when the delivery was stamped. */
export interface WebhookReplay {
  replayedAt: number
}

/** The functions `backend/backend.ts` deploys. */
export interface WebhookLogApi {
  /**
   * The delivery log, newest first: every verified delivery of both
   * providers with its outcome, and a row per kind of request refused
   * before any signature verified (`count`). Refused (`unauthenticated`,
   * `forbidden`) to anyone but an administrator now, in person. `limit`
   * defaults to 50, at most 200.
   */
  listAdminWebhooks: RegisteredQuery<'public', { limit?: number }, Promise<WebhookDelivery[]>>
  /**
   * Ask the delivery's provider to send it again: the billing provider
   * redelivers the webhook event where its API can (Polar), Resend replays it. Only a row with `canReplay` can be replayed. An administrator's write: refused as
   * `unauthenticated`, `forbidden` (`impersonating`, `admin_only`) or
   * `reauthentication_required`; `invalid_input` on `deliveryId` for one the
   * log does not hold; `unavailable` when the provider is not set up,
   * refuses, or has no API for it (reason `provider_unsupported`).
   */
  replayWebhook: RegisteredAction<'public', { service: WebhookService, deliveryId: string }, Promise<WebhookReplay>>
}

/** What the webhook log's domain returns. */
export interface WebhookLog {
  /** The functions to re-export from `backend/backend.ts`. */
  api: WebhookLogApi
}

export interface SetupWebhookLogOptions {
  /** The app-wide roles that read the log and replay, read fresh on every call. Default `['admin']`: keep it equal to the admin plugin's. */
  adminRoles?: string[]
  /** The accounts that read the log and replay by id, whatever their role. */
  adminUserIds?: string[]
  /** The path of the email webhook's route, where `routes.email` moved it. Default `/email/events`. */
  emailPath?: string
  /** The app's audit instance, where a replay is recorded; else the component's own trail. */
  audit?: Pick<Audit, 'recordBackendEvent'>
}

/** The `backend` component as the log reads it: the log, and the auth adapter administrators are read through. */
export interface WebhookLogComponents {
  backend: unknown
}

interface WebhookRefs {
  listRecent: FunctionReference<'query', 'internal', { limit?: number }, LoggedDelivery[]>
  entry: FunctionReference<'query', 'internal', { service: string, deliveryId: string }, { type?: string, outcome: WebhookOutcome, receivedAt: number, replayedAt?: number } | null>
  markReplayed: FunctionReference<'mutation', 'internal', { service: string, deliveryId: string }, number | null>
}

/** A provider's refusal of a replay, as the caller reads it. */
function refused(service: WebhookService, detail: string): Error {
  logBackend('warn', 'webhook.replay_refused', `The ${service} provider refused to send a delivery again: ${detail}`)
  return backendError('unavailable', { service, reason: 'provider_refused' }, `[nuxt-backend] The ${service} provider refused to send the delivery again: ${detail}`)
}

/** The billing provider redelivers a webhook event by its id, the delivery's `webhook-id`. */
async function replayBilling(deliveryId: string): Promise<void> {
  const name = billingProviderName(readEnv('BILLING_PROVIDER'))
  requireCapability(name, 'replay', 'send a webhook delivery again through its API, so resend it from the provider\'s dashboard')
  const accessToken = readEnv('BILLING_ACCESS_TOKEN')
  if (!accessToken) throw backendError('unavailable', { service: 'billing', reason: 'not_configured' }, '[nuxt-backend] Replaying a billing delivery needs BILLING_ACCESS_TOKEN on the deployment.')
  const client = createBillingProvider(name, { apiKey: accessToken, environment: billingEnvironment(backendEnvironment()) })
  try {
    await client.redeliver?.(deliveryId)
  }
  catch (error) {
    throw refused('billing', error instanceof Error ? error.message : String(error))
  }
}

/**
 * The email provider's webhook of this deployment: the one whose endpoint
 * is the email route on the deployment's own site. Another app's webhook of
 * the same team never stands in for it.
 */
async function emailWebhookId(resend: Resend, path: string): Promise<string> {
  const { data, error } = await listAll(options => resend.webhooks.list(options))
  if (!data) throw refused('email', error?.message ?? 'no answer listing the webhooks')
  const endpoint = `${readEnv('CONVEX_SITE_URL')?.replace(/\/+$/, '')}${path}`
  const found = data.find(webhook => webhook.endpoint.replace(/\/+$/, '') === endpoint)
  if (!found) throw refused('email', `no webhook of the team points at ${endpoint}`)
  return found.id
}

/** Resend replays a webhook event by its id, the delivery's `svix-id`, on the webhook it went to. */
async function replayEmail(deliveryId: string, path: string): Promise<void> {
  const key = readEnv('EMAIL_API_KEY')
  if (!key) throw backendError('unavailable', { service: 'email', reason: 'not_configured' }, '[nuxt-backend] Replaying an email delivery needs EMAIL_API_KEY on the deployment.')
  const resend = await emailProvider(key)
  const webhookId = await emailWebhookId(resend, path)
  const { error } = await resend.webhooks.events.replay({ webhookId, eventId: deliveryId })
  if (error) throw refused('email', error.message)
}

/** Whether a replay can work here for each service: nothing on a preview or a demo, and billing only where the provider's API does it. */
function replayable(): (row: LoggedDelivery) => boolean {
  if (!runsProviderAdminActions(backendEnvironment())) return () => false
  // An unknown BILLING_PROVIDER replays nothing. It must not take the log away: the log is where to look then.
  const provider = readEnv('BILLING_PROVIDER')?.trim().toLowerCase() || 'polar'
  const billing = Object.entries(BILLING_CAPABILITIES).some(([name, { replay }]) => name === provider && replay)
  // A tally counts requests refused before any signature verified: there is nothing to send again.
  // Nor is there for what the package read from the provider itself (`return:<key>`, `resync:…`): no provider's id has a colon.
  return row => row.count === undefined && (row.service !== 'billing' || (billing && !row.deliveryId.includes(':')))
}

/**
 * The webhook delivery log and its replay, for administrators: the two
 * functions behind the admin console's
 * Webhooks tab and DevTools' webhook feed.
 */
export function setupWebhookLog(components: WebhookLogComponents, options: SetupWebhookLogOptions = {}): WebhookLog {
  const backend = components.backend as { webhooks: WebhookRefs, audit?: unknown }
  const refs = backend.webhooks
  const administrators: Administrators = { roles: options.adminRoles ?? DEFAULT_ADMIN_ROLES, userIds: options.adminUserIds ?? [] }
  const fn = packagedBuilders({ components: components as never, administrators })
  const trail = options.audit ?? (backend.audit ? setupAudit(components as never) : undefined)

  const listAdminWebhooks = fn.query('listAdminWebhooks', {
    policy: { access: 'admin' },
    args: { limit: v.optional(v.number()) },
    returns: v.array(vWebhookDeliveryRow.extend({ canReplay: v.boolean() })),
    handler: async (ctx, { limit }): Promise<WebhookDelivery[]> => {
      const canReplay = replayable()
      return (await ctx.runQuery(refs.listRecent, { limit })).map(row => ({ ...row, canReplay: canReplay(row) }))
    },
  })

  const replayWebhook = fn.action('replayWebhook', {
    policy: { access: 'admin', recentSignIn: true },
    args: { service: v.union(v.literal('billing'), v.literal('email')), deliveryId: v.string() },
    returns: v.object({ replayedAt: v.number() }),
    handler: async (ctx, { service, deliveryId }): Promise<WebhookReplay> => {
      // A public sandbox lets anyone be an administrator: a replay there reaches the provider for real.
      requireProviderAdminEnvironment('replayWebhook', 'a replay asks the provider to send a delivery again')
      const entry = await ctx.runQuery(refs.entry, { service, deliveryId })
      if (!entry) throw backendError('invalid_input', { field: 'deliveryId' }, '[nuxt-backend] replayWebhook: the log holds no verified delivery with this id.')
      await (service === 'billing' ? replayBilling(deliveryId) : replayEmail(deliveryId, options.emailPath ?? '/email/events'))
      const replayedAt = await ctx.runMutation(refs.markReplayed, { service, deliveryId }) ?? Date.now()
      if (trail) {
        await trail.recordBackendEvent(ctx as never, { type: 'webhook.replayed', data: { service, delivery: deliveryId, ...(entry.type ? { type: entry.type } : {}) } } as never)
      }
      return { replayedAt }
    },
  })

  return { api: { listAdminWebhooks, replayWebhook } as WebhookLogApi }
}
