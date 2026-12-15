import { BILLING_WEBHOOK_PROVISION_EVENTS, type BillingCatalog } from '../../convex/billing/catalog'
import { finding, type FindingId, type PreflightFinding } from '../../diagnostics/findings'
import type { ProviderAccount, ProviderAccountSettings, ProviderEmail } from '../../convex/billing/providers/objects'
import type { BillingProvider, WebhookEndpoint } from '../../convex/billing/providers/provider'

// `doctor --fix`'s half at the billing provider: the organization settings
// the warn-only billing findings recommend, and the webhook endpoint of the
// deployment. Each change is named before it is made, and made only once a
// person at a terminal confirms it (or `--yes` says so for a script). It
// turns settings on, never off, and never touches seat settings.

/** The customer emails the inbox leans on, besides the trial reminder: each one turned back on, never off. */
const CUSTOMER_EMAILS = [
  'orderConfirmation',
  'subscriptionConfirmation',
  'subscriptionRenewal',
  'subscriptionPastDue',
  'subscriptionCancellation',
  'subscriptionEnded',
  'renewalReminder',
] as const satisfies readonly ProviderEmail[]

/** The trial reminder: the provider's email three days before a trial turns into a charge. */
const TRIAL_REMINDER = 'trialReminder' satisfies ProviderEmail

/** One change `doctor --fix` would make at the billing provider. */
export interface ProviderChange {
  /** What it is, for `--json` and the tests. */
  key: 'trial-abuse' | 'trial-reminders' | 'customer-emails' | 'webhook-enabled' | 'webhook-events'
  /** The finding that recommends it. */
  finding: FindingId
  /** The change in words, for the confirmation. */
  description: string
}

/** The deployment's webhook endpoint at the provider. */
export interface ProviderEndpoint extends Pick<WebhookEndpoint, 'id' | 'enabled' | 'events'> {
  url: string
}

/** The plans that offer a trial of their own (a plan pass's trial is the pass). */
function trialPlans(catalog: BillingCatalog): string[] {
  return Object.entries(catalog.plans ?? {}).filter(([, plan]) => !plan.retired && plan.trial && !plan.trial.pass).map(([key]) => key)
}

/** A customer email's name in words: `subscriptionPastDue` → `subscription past due`. */
export function emailWords(name: string): string {
  return name.replace(/[A-Z]/g, letter => ` ${letter.toLowerCase()}`)
}

/**
 * The settings changes the findings recommend: trial abuse prevention and
 * the trial reminder when a plan has a trial, and every customer email the
 * inbox leans on back on. Nothing is ever turned off.
 */
export function planSettingChanges(catalog: BillingCatalog, { settings }: Pick<ProviderAccount, 'settings'>): ProviderChange[] {
  const changes: ProviderChange[] = []
  const trials = trialPlans(catalog).length > 0
  if (trials && !settings.oneTrialPerCustomer) {
    changes.push({ key: 'trial-abuse', finding: 'billing-trial-abuse', description: 'Turn on trial abuse prevention, so one customer cannot start the same trial again.' })
  }
  if (trials && settings.emails[TRIAL_REMINDER] === false) {
    changes.push({ key: 'trial-reminders', finding: 'billing-customer-emails', description: 'Turn on the trial reminder, so a customer hears before a trial turns into a charge.' })
  }
  const off = CUSTOMER_EMAILS.filter(name => settings.emails[name] === false)
  if (off.length > 0) {
    changes.push({ key: 'customer-emails', finding: 'billing-customer-emails', description: `Turn the provider's ${off.map(emailWords).join(', ')} customer email${off.length === 1 ? '' : 's'} back on.` })
  }
  return changes
}

/** The changes the deployment's endpoint needs: back on (once its route answered the probe), and every event the package handles. */
export function planEndpointChanges(endpoint: ProviderEndpoint, { routeHealthy }: { routeHealthy: boolean }): ProviderChange[] {
  const changes: ProviderChange[] = []
  if (!endpoint.enabled && routeHealthy) {
    changes.push({ key: 'webhook-enabled', finding: 'billing-webhook-enabled', description: `Turn the webhook endpoint ${endpoint.url} back on: its route answers the probe now.` })
  }
  const missing = missingEvents(endpoint)
  if (missing.length > 0) {
    changes.push({ key: 'webhook-events', finding: 'billing-webhook-events', description: `Subscribe the webhook endpoint to ${missing.join(', ')}.` })
  }
  return changes
}

/** The events the package handles that the endpoint is not subscribed to. */
export function missingEvents(endpoint: Pick<ProviderEndpoint, 'events'>): string[] {
  const events = new Set(endpoint.events)
  return BILLING_WEBHOOK_PROVISION_EVENTS.filter(event => !events.has(event))
}

/** What `doctor` reports of the deployment's endpoint at the billing provider. */
export function billingEndpointFindings(endpoint: ProviderEndpoint | null, url: string): PreflightFinding[] {
  if (!endpoint) return []
  const missing = missingEvents(endpoint)
  return [
    endpoint.enabled
      ? finding('billing-webhook-enabled', 'pass', `The billing provider delivers to ${url}.`)
      : finding(
          'billing-webhook-enabled',
          'warn',
          `The billing provider turned the webhook endpoint ${url} off after its deliveries kept failing: subscriptions, orders and refunds reach the deployment no more.`,
          'Run `npx nuxt-backend doctor --fix`: once the route answers its probe, it turns the endpoint back on (after you confirm), and you can replay what was held back.',
        ),
    missing.length === 0
      ? finding('billing-webhook-events', 'pass', 'The billing webhook endpoint is subscribed to every event the package handles.')
      : finding(
          'billing-webhook-events',
          'warn',
          `The billing webhook endpoint is not subscribed to ${missing.join(', ')}: the deployment never hears of ${missing.length === 1 ? 'it' : 'them'}.`,
          'Run `npx nuxt-backend doctor --fix`: it subscribes the endpoint to them, after you confirm.',
        ),
  ]
}

/** The account the token belongs to, with its settings; `null` when the provider cannot be read, or has none to read. */
export async function readProviderAccount(provider: Pick<BillingProvider, 'account'>): Promise<ProviderAccount | null> {
  return await provider.account?.read().catch(() => null) ?? null
}

/** The endpoint at `url`; `null` when there is none, or the provider cannot be read. */
export async function readProviderEndpoint(provider: Pick<BillingProvider, 'webhooks'>, url: string): Promise<ProviderEndpoint | null> {
  const endpoint = await provider.webhooks?.find(url).catch(() => null)
  return endpoint ? { id: endpoint.id, url, enabled: endpoint.enabled, events: endpoint.events } : null
}

/**
 * Make the confirmed changes: one update of the account for the settings,
 * only the recommended ones turned on, and one of the endpoint. The endpoint
 * is the one the person was asked about, or none: a new one would sign with
 * a secret the deployment does not hold.
 */
export async function applyProviderChanges(provider: Pick<BillingProvider, 'account' | 'webhooks'>, endpoint: ProviderEndpoint | null, changes: readonly ProviderChange[]): Promise<void> {
  const keys = new Set(changes.map(change => change.key))
  const settings = settingsUpdate(keys)
  if (settings) await provider.account?.update(settings)
  const turnOn = keys.has('webhook-enabled')
  const subscribe = keys.has('webhook-events')
  if (!endpoint || !(turnOn || subscribe)) return
  // Deleted, or moved to another URL, while the person was asked.
  if ((await provider.webhooks?.find(endpoint.url))?.id !== endpoint.id) throw endpointGone(endpoint)
  try {
    // An endpoint subscribed while it is off stays off: only its own change turns it on.
    await provider.webhooks?.update(endpoint.id, {
      ...(subscribe ? { events: [...new Set([...endpoint.events, ...BILLING_WEBHOOK_PROVISION_EVENTS])] } : {}),
      ...(turnOn ? { enabled: true } : {}),
    })
  }
  catch (error) {
    throw (error as { statusCode?: unknown }).statusCode === 404 ? endpointGone(endpoint) : error
  }
}

/** The endpoint the changes were confirmed for is not there to change. */
function endpointGone({ url }: ProviderEndpoint): Error {
  return new Error(`the webhook endpoint at ${url} is gone: it was deleted or given another URL since it was read. Nothing was created in its place: run \`npx nuxt-backend billing sync\`, which makes one and stores its secret.`)
}

/** The settings the confirmed changes turn on; `null` for none. */
function settingsUpdate(keys: ReadonlySet<ProviderChange['key']>): Partial<ProviderAccountSettings> | null {
  const emails = [...keys.has('trial-reminders') ? [TRIAL_REMINDER] : [], ...keys.has('customer-emails') ? CUSTOMER_EMAILS : []]
  const settings = {
    ...(keys.has('trial-abuse') ? { oneTrialPerCustomer: true } : {}),
    ...(emails.length > 0 ? { emails: Object.fromEntries(emails.map(name => [name, true])) } : {}),
  }
  return Object.keys(settings).length > 0 ? settings : null
}
