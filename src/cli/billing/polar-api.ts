import { pathSegment as id, providerClient, type ProviderRequest } from '../../convex/billing/providers/http'
import { ProviderHttpError } from '../../convex/billing/providers/types'
import type { CatalogInterval } from '../../convex/billing/catalog'
import type { Environment } from './provider'

// The Polar API calls the CLI makes — `billing sync`, `doctor`, `env rotate`
// and the MCP server's billing tools — over the runtime adapter's HTTP path
// (src/convex/billing/providers/http.ts). Each call answers a result,
// `{ ok, value }` or `{ ok: false, error }`, and never throws. The CLI
// writes camelCase: a request's keys go out in snake_case and an answer's
// come back camelCase, except the keys of a record that are data (metadata,
// custom field data), which stay as they are. Dates stay the ISO strings
// the API sends.

/** The API's root, by environment. */
export const POLAR_API_URLS: Readonly<Record<Environment, string>> = {
  sandbox: 'https://sandbox-api.polar.sh/v1/',
  production: 'https://api.polar.sh/v1/',
}

/** The most of a refusal's body an error quotes. */
const DETAIL_LIMIT = 600

/** Where the CLI's calls go: the environment's API, with an organization access token. */
export interface PolarClient {
  readonly baseUrl: string
  readonly accessToken: string
  readonly fetch: typeof fetch
}

/** A client for the environment's API. `fetch` is the global one, read at each request, unless a test passes its own. */
export function polarClient({ accessToken, environment, fetch: fetchImpl }: { accessToken: string, environment: Environment, fetch?: typeof fetch }): PolarClient {
  return { baseUrl: POLAR_API_URLS[environment], accessToken, fetch: fetchImpl ?? ((input, init) => globalThis.fetch(input, init)) }
}

/** What one call answered: the value, or why there is none. */
export type PolarResult<T> = { ok: true, value: T, error?: undefined } | { ok: false, error: Error, value?: undefined }

/** One page of a list. */
export interface PolarPage<T> {
  result: { items: T[], pagination: { totalCount: number, maxPage: number } }
}

/** A list's paging and the metadata filter (`metadata[key]=value`). */
export interface ListRequest {
  page?: number
  limit?: number
  metadata?: Record<string, string>
}

/** An object's metadata: what the provider keeps, by key. */
export type Metadata = Record<string, string | number | boolean>

/** Records whose keys are data: kept as they are both ways. */
const DATA_RECORDS = new Set(['metadata', 'custom_field_data', 'customer_metadata', 'payment_processor_metadata', 'benefit_metadata'])

const snakeKey = (key: string) => key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)
const camelKey = (key: string) => key.replace(/_([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase())

/** Rename every key of a JSON value, but a data record's own. */
function renamed(value: unknown, rename: (key: string) => string, data = false): unknown {
  if (Array.isArray(value)) return value.map(entry => renamed(entry, rename))
  if (typeof value !== 'object' || value === null || value instanceof Date) return value
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    const wire = snakeKey(key)
    return [data ? key : rename(key), data ? entry : renamed(entry, rename, DATA_RECORDS.has(wire) && !Array.isArray(entry))]
  }))
}

/** A request body as the API takes it: snake_case keys. */
const wireBody = (body: unknown): unknown => renamed(body, snakeKey)

/** An answer as the CLI reads it: camelCase keys. */
const readAnswer = (answer: unknown): unknown => renamed(answer, camelKey)

/** A list's query: snake_case keys, the metadata filter as `metadata[key]`, a date as ISO. */
function wireQuery(query: Record<string, unknown>): Record<string, string | number | boolean | undefined> {
  const wire: Record<string, string | number | boolean | undefined> = {}
  for (const [key, value] of Object.entries(query)) {
    if (key === 'metadata' && typeof value === 'object' && value !== null) {
      for (const [name, entry] of Object.entries(value)) wire[`metadata[${name}]`] = String(entry)
    }
    else if (value instanceof Date) wire[snakeKey(key)] = value.toISOString()
    else if (value !== undefined && value !== null) wire[snakeKey(key)] = value as string | number | boolean
  }
  return wire
}

/** The `detail` a refusal's JSON body gives: Polar's reasons, per field for a 422. */
function detailOf(body: string): unknown {
  try {
    return (JSON.parse(body) as { detail?: unknown }).detail
  }
  catch {
    return undefined
  }
}

/**
 * A refusal with what the provider said: the CLI's own runs, so the body
 * names the field it refused. Its `detail` is kept on the error too, where
 * `billing sync` reads the reasons of a request found invalid.
 */
function withDetail(error: unknown, detail: string | undefined): Error {
  if (!(error instanceof Error)) return new Error(String(error))
  if (error instanceof ProviderHttpError && detail) {
    const text = detail.length > DETAIL_LIMIT ? `${detail.slice(0, DETAIL_LIMIT)}…` : detail
    error.message = `${error.message.replace(/\.$/, '')}: ${text}`
    Object.assign(error, { detail: detailOf(detail) })
  }
  return error
}

/** Send one request, and read its answer: the body written and the answer read as the calls below do. */
export async function polarRequest<T>(client: PolarClient, operation: string, request: ProviderRequest): Promise<PolarResult<T>> {
  let detail: string | undefined
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await client.fetch(input, init)
    if (!response.ok) detail = await response.clone().text().catch(() => undefined)
    return response
  }
  const call = providerClient('polar', client.baseUrl, { authorization: `Bearer ${client.accessToken}`, accept: 'application/json' }, fetchImpl)
  try {
    const answer = await call(operation, { ...request, ...(request.body === undefined ? {} : { body: wireBody(request.body) }) })
    return { ok: true, value: readAnswer(answer) as T }
  }
  catch (error) {
    return { ok: false, error: withDetail(error, detail) }
  }
}

/** A list call: one page of `path`. */
const lister = <T, Query extends object = ListRequest>(operation: string, path: string) =>
  async (client: PolarClient, query: Query = {} as Query): Promise<PolarResult<PolarPage<T>>> => {
    const answer = await polarRequest<PolarPage<T>['result']>(client, operation, { method: 'GET', path, query: wireQuery(query as Record<string, unknown>) })
    return answer.ok ? { ok: true, value: { result: answer.value } } : answer
  }

// --- What the CLI reads ---

/** A price as a product lists it. */
export type Price = {
  id: string
  amountType: string
  isArchived: boolean
  priceAmount?: number
  priceCurrency?: string
  meterId?: string
}

export interface Benefit {
  id: string
  type: string
  description: string
  metadata: Metadata
  properties?: Record<string, unknown>
}

export interface Product {
  id: string
  name: string
  description?: string | null
  isArchived: boolean
  visibility?: string
  recurringInterval: string | null
  trialInterval?: 'day' | 'week' | 'month' | 'year' | null
  trialIntervalCount?: number | null
  meterInterval?: string | null
  prices: Price[]
  benefits: Benefit[]
  metadata: Metadata
}

export interface Meter {
  id: string
  name: string
  aggregation: { func: string, property?: string }
  filter: { conjunction: string, clauses: Array<Record<string, unknown>> }
  metadata: Metadata
}

export interface CustomField {
  id: string
  slug: string
  name: string
  type: string
  metadata: Metadata
}

export interface Organization {
  id: string
  slug: string
  defaultPresentmentCurrency?: string
  subscriptionSettings: {
    allowMultipleSubscriptions: boolean
    prorationBehavior: string
    benefitRevocationGracePeriod: number
    preventTrialAbuse: boolean
  } & Record<string, unknown>
  customerEmailSettings: Record<string, unknown>
  customerPortalSettings: { subscription: { updatePlan: boolean, pause?: boolean } } & Record<string, unknown>
}

export interface WebhookEndpoint {
  id: string
  url: string
  enabled?: boolean
  events?: string[]
  secret: string
}

export interface CheckoutLink {
  id: string
  label?: string | null
  products?: Array<{ id: string, isArchived?: boolean }>
}

export interface Customer {
  id: string
  externalId?: string | null
  email: string
  name?: string | null
  createdAt: string
}

export interface Subscription {
  id: string
  customerId: string
  productId: string
  product?: { name: string } | null
  status: string
  currentPeriodEnd?: string | null
  cancelAtPeriodEnd: boolean
}

export interface UsageEvent {
  id: string
  name: string
  timestamp: string
  customerId?: string | null
  externalCustomerId?: string | null
  metadata?: Record<string, unknown>
}

export interface PolarWebhookDelivery {
  id: string
  createdAt: string
  succeeded: boolean
  httpCode?: number | null
  webhookEvent?: { type: string } | null
}

/** A discount as the provider lists it. */
export interface Discount {
  id: string
  name: string
  code: string | null
  type: string
  basisPoints?: number
  amounts?: Record<string, number>
  duration: string
  durationInMonths?: number
  startsAt: string | null
  endsAt: string | null
  maxRedemptions: number | null
  redemptionsCount: number
  products: Array<{ id: string }>
  metadata: Metadata
  createdAt: string
}

// --- What the CLI writes ---

/** A new price, or an existing one kept by its id. */
export type PriceCreate
  = | { amountType: 'fixed', priceAmount: number, priceCurrency?: string, taxBehavior?: string }
    | { amountType: 'metered_unit', meterId: string, unitAmount: number | string, capAmount?: number, priceCurrency?: string, taxBehavior?: string }

export interface ProductCreate {
  name: string
  description?: string
  recurringInterval: CatalogInterval | null
  prices: PriceCreate[]
  trialInterval?: 'day' | 'week' | 'month' | 'year'
  trialIntervalCount?: number
  meterInterval?: 'month'
  meterIntervalCount?: number
  attachedCustomFields?: Array<{ customFieldId: string, required: boolean }>
  visibility?: 'public' | 'private'
  metadata: Metadata
}

export interface ProductUpdate {
  prices?: Array<PriceCreate | { id: string }>
  isArchived?: boolean
  trialInterval?: 'day' | 'week' | 'month' | 'year' | null
  trialIntervalCount?: number | null
}

export type BenefitCreate
  = | { type: 'feature_flag', description: string, properties: Record<string, never>, metadata: Metadata }
    | { type: 'custom', description: string, properties: { note: string | null }, metadata: Metadata }

export interface BenefitUpdate { type: 'feature_flag' | 'custom', metadata: Metadata }

export interface CustomFieldCreate {
  type: 'text' | 'number' | 'date' | 'checkbox' | 'select'
  slug: string
  name: string
  properties: Record<string, unknown>
  metadata: Metadata
}

export interface MeterCreate {
  name: string
  filter: { conjunction: 'and' | 'or', clauses: Array<{ property: string, operator: string, value: string | number | boolean }> }
  aggregation: { func: 'count' } | { func: 'sum', property: string }
  metadata: Metadata
}

/** A discount's create or update, as `billing sync` builds it. */
export type DiscountWrite = Record<string, unknown>

// --- The calls ---

export const benefitsList = lister<Benefit>('benefit list', 'benefits/')
export const benefitsCreate = (client: PolarClient, body: BenefitCreate) => polarRequest<Benefit>(client, 'benefit create', { method: 'POST', path: 'benefits/', body })
export const benefitsUpdate = (client: PolarClient, { id: benefitId, requestBody }: { id: string, requestBody: BenefitUpdate }) =>
  polarRequest<Benefit>(client, 'benefit update', { method: 'PATCH', path: `benefits/${id(benefitId)}`, body: requestBody })

export const checkoutLinksList = lister<CheckoutLink>('checkout link list', 'checkout-links/')

export const customFieldsList = lister<CustomField>('custom field list', 'custom-fields/')
export const customFieldsCreate = (client: PolarClient, body: CustomFieldCreate) => polarRequest<CustomField>(client, 'custom field create', { method: 'POST', path: 'custom-fields/', body })

export const customersList = lister<Customer, ListRequest & { query?: string }>('customer list', 'customers/')
export const customersGet = (client: PolarClient, { id: customerId }: { id: string }) => polarRequest<Customer>(client, 'customer read', { method: 'GET', path: `customers/${id(customerId)}` })

export const discountsList = lister<Discount>('discount list', 'discounts/')
export const discountsCreate = (client: PolarClient, body: DiscountWrite) => polarRequest<Discount>(client, 'discount create', { method: 'POST', path: 'discounts/', body })
export const discountsUpdate = (client: PolarClient, { id: discountId, discountUpdate }: { id: string, discountUpdate: DiscountWrite }) =>
  polarRequest<Discount>(client, 'discount update', { method: 'PATCH', path: `discounts/${id(discountId)}`, body: discountUpdate })

export const eventsList = lister<UsageEvent, ListRequest & { customerId?: string, name?: string }>('event list', 'events/')

export const metersList = lister<Meter>('meter list', 'meters/')
export const metersCreate = (client: PolarClient, body: MeterCreate) => polarRequest<Meter>(client, 'meter create', { method: 'POST', path: 'meters/', body })
/** What a meter took in a window, in buckets of `interval`. */
export const metersQuantities = (client: PolarClient, { id: meterId, ...query }: { id: string, startTimestamp: Date, endTimestamp: Date, interval: 'hour' | 'day' | 'week' | 'month' | 'year' }) =>
  polarRequest<{ total: number, quantities: Array<{ timestamp: string, quantity: number }> }>(client, 'meter quantities', { method: 'GET', path: `meters/${id(meterId)}/quantities`, query: wireQuery(query) })

export const organizationsListOrganizations = lister<Organization>('organization list', 'organizations/')
export const organizationsUpdate = (client: PolarClient, { id: organizationId, organizationUpdate }: { id: string, organizationUpdate: Record<string, unknown> }) =>
  polarRequest<Organization>(client, 'organization update', { method: 'PATCH', path: `organizations/${id(organizationId)}`, body: organizationUpdate })

export const productsList = lister<Product, ListRequest & { isArchived?: boolean }>('product list', 'products/')
export const productsCreate = (client: PolarClient, body: ProductCreate) => polarRequest<Product>(client, 'product create', { method: 'POST', path: 'products/', body })
export const productsUpdate = (client: PolarClient, { id: productId, productUpdate }: { id: string, productUpdate: ProductUpdate }) =>
  polarRequest<Product>(client, 'product update', { method: 'PATCH', path: `products/${id(productId)}`, body: productUpdate })
export const productsUpdateBenefits = (client: PolarClient, { id: productId, productBenefitsUpdate }: { id: string, productBenefitsUpdate: { benefits: string[] } }) =>
  polarRequest<Product>(client, 'product benefits update', { method: 'POST', path: `products/${id(productId)}/benefits`, body: productBenefitsUpdate })

export const subscriptionsList = lister<Subscription, ListRequest & { customerId?: string, active?: boolean }>('subscription list', 'subscriptions/')

export const webhooksListWebhookEndpoints = lister<WebhookEndpoint>('webhook endpoint list', 'webhooks/endpoints')
export const webhooksListWebhookDeliveries = lister<PolarWebhookDelivery>('webhook delivery list', 'webhooks/deliveries')
export const webhooksCreateWebhookEndpoint = (client: PolarClient, body: { url: string, format: 'raw', events: string[] }) =>
  polarRequest<WebhookEndpoint>(client, 'webhook endpoint create', { method: 'POST', path: 'webhooks/endpoints', body })
export const webhooksUpdateWebhookEndpoint = (client: PolarClient, { id: endpointId, webhookEndpointUpdate }: { id: string, webhookEndpointUpdate: Record<string, unknown> }) =>
  polarRequest<WebhookEndpoint>(client, 'webhook endpoint update', { method: 'PATCH', path: `webhooks/endpoints/${id(endpointId)}`, body: webhookEndpointUpdate })
export const webhooksResetWebhookEndpointSecret = (client: PolarClient, { id: endpointId }: { id: string }) =>
  polarRequest<WebhookEndpoint>(client, 'webhook secret reset', { method: 'PATCH', path: `webhooks/endpoints/${id(endpointId)}/secret` })
