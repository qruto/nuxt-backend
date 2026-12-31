import { BILLING_WEBHOOK_PROVISION_EVENTS } from '../../convex/billing/catalog'
import { DODO_WEBHOOK_EVENTS } from '../../convex/billing/providers/dodo/index'
import type { BillingProvider, WebhookEndpoint } from '../../convex/billing/providers/provider'
import { STRIPE_WEBHOOK_EVENTS } from '../../convex/billing/providers/stripe/index'
import { type BillingProviderName, ProviderAnswerError } from '../../convex/billing/providers/types'
import type { SyncLogEntry } from './provider'

// The webhook endpoint step of `billing sync`, the same on every provider:
// the endpoint at the deployment's URL is read through the adapter's
// `webhooks.find`, and made or brought in line through `webhooks.ensure`.
// A dry run (and so `billing check`) reads it and writes nothing.

/** The events the billing pipeline reads, by provider: what its endpoint is subscribed to. Creem's endpoint is the merchant's to make. */
const WEBHOOK_EVENTS: Readonly<Partial<Record<BillingProviderName, readonly string[]>>> = {
  polar: BILLING_WEBHOOK_PROVISION_EVENTS,
  stripe: STRIPE_WEBHOOK_EVENTS,
  dodo: DODO_WEBHOOK_EVENTS,
}

type Webhooks = NonNullable<BillingProvider['webhooks']>

/** The webhook endpoint at the URL a sync was given, found or created. */
export interface ProvisionedWebhook {
  id: string
  /** Its signing secret as the provider reports it — stored, never printed. */
  secret: string | undefined
  /** Created by this run, so the secret is new. */
  created: boolean
  /** It was there, and this run made it a new secret: the one it had verifies nothing any more. */
  reset?: true
}

export interface WebhookStepOptions {
  /** The endpoint's URL. */
  url: string
  dryRun: boolean
  /**
   * Why a missing endpoint must not be created this run, logged in its
   * place: `billing sync` sets it when the new endpoint's secret would
   * replace one the deployment already holds.
   */
  blocked?: string
  /**
   * The deployment takes the endpoint's secret: it holds none, or `--force`
   * replaces its own. Where the provider shows a secret only as it makes one
   * (Polar), an endpoint that exists is made a new one.
   */
  takesSecret?: boolean
}

/** What an endpoint the provider holds lacks of what the sync wants, in words; empty when nothing. */
function endpointChanges(found: WebhookEndpoint, events: readonly string[]): string {
  const missing = events.filter(event => !found.events.includes(event))
  return [
    ...found.enabled ? [] : ['turned off at the provider, so it receives nothing'],
    ...missing.length > 0 ? [`not subscribed to ${missing.join(', ')}`] : [],
    ...found.outdated ? [`its payloads come in API version ${found.outdated.from}, not ${found.outdated.to}`] : [],
  ].join('; ')
}

/** No endpoint at `url` yet: created, unless `blocked` says why not or it is a dry run. */
async function createEndpoint(webhooks: Webhooks, events: readonly string[], { url, dryRun, blocked }: WebhookStepOptions, log: SyncLogEntry[]): Promise<ProvisionedWebhook | undefined> {
  if (blocked || dryRun) {
    log.push(blocked ? { action: 'warn', kind: 'webhook', key: url, note: blocked } : { action: 'would-create', kind: 'webhook', key: url })
    return undefined
  }
  const made = await webhooks.ensure(url, events)
  log.push({ action: 'created', kind: 'webhook', key: url, id: made.id })
  return { id: made.id, secret: made.secret ?? undefined, created: true }
}

/** A new signing secret for the endpoint; `undefined` where the provider made one and its answer does not show it, which the sync reports. */
async function newSecret({ rotateSecret }: BillingProvider, endpointId: string): Promise<string | undefined> {
  try {
    return (await rotateSecret?.(endpointId))?.secret
  }
  catch (error) {
    if (error instanceof ProviderAnswerError) return undefined
    throw error
  }
}

/**
 * The endpoint at `url`: read, then created, or turned back on and
 * subscribed to the events it misses, through the adapter. An endpoint the
 * provider holds as the sync wants it is not written, unless only a write
 * reveals its secret (Dodo), or the deployment takes a secret the provider
 * shows only as it makes one (Polar): the endpoint is made a new one then,
 * the last write of the run. One entry goes in the log. Creem's API makes
 * endpoints too, but its adapter does not yet: the entry says what to do.
 */
export async function syncWebhookEndpoint(client: BillingProvider, provider: BillingProviderName, options: WebhookStepOptions, log: SyncLogEntry[]): Promise<ProvisionedWebhook | undefined> {
  const { url, dryRun } = options
  const events = WEBHOOK_EVENTS[provider]
  if (!client.webhooks || !events) {
    log.push({ action: 'warn', kind: 'webhook', key: url, note: `the sync does not make ${provider}'s webhook endpoint: add ${url} in its dashboard, and put its secret in BILLING_WEBHOOK_SECRET` })
    return undefined
  }
  const found = await client.webhooks.find(url)
  if (!found) return createEndpoint(client.webhooks, events, options, log)
  const lacking = endpointChanges(found, events)
  const resets = found.secret === null && options.takesSecret === true && client.rotateSecret !== undefined
  const changes = [lacking, ...resets ? ['a new signing secret for the deployment, as the provider does not show the one it has'] : []].filter(Boolean).join('; ')
  log.push(changes
    ? { action: dryRun ? 'would-update' : 'updated', kind: 'webhook', key: url, id: found.id, note: changes }
    : { action: 'exists', kind: 'webhook', key: url, id: found.id })
  if (dryRun) return undefined
  const written = lacking || (found.secret === null && !client.rotateSecret) ? await client.webhooks.ensure(url, events) : null
  if (resets) return { id: found.id, secret: await newSecret(client, found.id), created: false, reset: true }
  return { id: found.id, secret: written?.secret ?? found.secret ?? undefined, created: false }
}
