import { num, pathSegment as id, type ProviderCall, str } from '../http.js'
import type { DiscountWrite, ProviderEmail } from '../objects.js'
import { type BillingProvider, MANAGED_BY, type ProductPriceWrite, type ProductWrite, type UsagePriceWrite } from '../provider.js'
import { ProviderAnswerError, BillingHttpError } from '../types.js'
import { POLAR_EMAILS, polarAccount, polarCheckoutField, polarCheckoutLink, polarDiscount, polarFeature, polarMeter, polarOrganization, polarProduct } from './objects.js'
import { everyPolarPage, type Page, type Raw, readAs } from './pages.js'

// The catalog half of the Polar adapter: what `billing sync`, `doctor` and
// `doctor --fix` read and write, and no request of a customer's reaches.

/** The members of the adapter this file makes, each whole: what Polar's adapter has that a caller of any provider's must ask for. */
export interface PolarCatalog extends Required<Pick<BillingProvider, 'meters' | 'features' | 'account' | 'organization' | 'checkoutFields' | 'checkoutLinks'>> {
  readonly catalog: Required<BillingProvider['catalog']>
  readonly discounts: Required<NonNullable<BillingProvider['discounts']>>
}

/**
 * The API version a discount's limit per customer is read and set under:
 * one that has the field. The other calls name none, and get the
 * organization's own.
 */
export const DISCOUNT_LIMIT_API_VERSION = '2026-10'

const tagged = (key: string | null, metadata?: Raw): Raw => ({ ...metadata, ...(key ? { key } : {}), managedBy: MANAGED_BY })

const fixedPrice = ({ amount, currency, taxBehavior }: ProductPriceWrite): Raw => ({ amount_type: 'fixed', price_amount: amount, price_currency: currency, tax_behavior: taxBehavior })
const usagePrice = ({ meterId, unitAmount, cap, currency, taxBehavior }: UsagePriceWrite): Raw => ({ amount_type: 'metered_unit', meter_id: meterId, unit_amount: unitAmount, cap_amount: cap, price_currency: currency, tax_behavior: taxBehavior })

/** The trial a product is written with: its own, or its days. */
const trialOf = (product: ProductWrite) => product.trial ?? (product.trialDays ? { interval: 'day' as const, count: product.trialDays } : null)

/** A product as the catalog writes it: a fixed price per currency, one per meter it bills, the catalog key in the metadata. */
function productBody(product: ProductWrite): Raw {
  return {
    name: product.name,
    description: product.description,
    prices: [...product.prices.map(fixedPrice), ...(product.usagePrices ?? []).map(usagePrice)],
    attached_custom_fields: product.checkoutFields?.map(field => ({ custom_field_id: field.id, required: field.required })),
    visibility: product.private === undefined ? undefined : product.private ? 'private' : 'public',
    metadata: tagged(product.key, product.metadata),
  }
}

/** A new product: its interval and its meters' cycle are set once, and a trial only where it has one. */
function newProductBody(product: ProductWrite): Raw {
  const trial = trialOf(product)
  return {
    ...productBody(product),
    recurring_interval: product.interval,
    ...(trial ? { trial_interval: trial.interval, trial_interval_count: trial.count } : {}),
    ...(product.meterCycle ? { meter_interval: product.meterCycle, meter_interval_count: 1 } : {}),
  }
}

const isoOf = (time: number | null | undefined) => time === undefined ? undefined : time === null ? null : new Date(time).toISOString()

/** The terms of a discount a write names, as Polar takes them; its kind and duration are set once, as it is made. */
function discountBody(discount: DiscountWrite): Raw {
  return {
    name: discount.name,
    code: discount.code,
    basis_points: discount.percentOff === undefined || discount.percentOff === null ? undefined : Math.round(discount.percentOff * 100),
    amounts: discount.amountOff ?? undefined,
    duration_in_months: discount.months ?? undefined,
    starts_at: isoOf(discount.startsAt),
    ends_at: isoOf(discount.endsAt),
    max_redemptions: discount.maxRedemptions,
    products: discount.productIds,
  }
}

function newDiscountBody(discount: DiscountWrite): Raw {
  const percentage = discount.percentOff !== undefined && discount.percentOff !== null
  return {
    ...discountBody(discount),
    name: discount.name ?? discount.key,
    type: percentage ? 'percentage' : 'fixed',
    duration: discount.duration ?? (discount.months ? 'repeating' : 'once'),
    metadata: tagged(discount.key, discount.metadata),
  }
}

/** The catalog members of the Polar adapter. */
export function polarCatalog(call: ProviderCall): PolarCatalog {
  // An organization access token lists its own organization alone.
  const readOrganization = async (): Promise<Raw> => {
    const answer = await call<Page>('organization read', { method: 'GET', path: 'organizations/', query: { limit: 1 } })
    const organization = (Array.isArray(answer?.items) ? answer.items[0] : undefined) as Raw | undefined
    if (!organization) throw new ProviderAnswerError('polar', 'organization read')
    return organization
  }
  const writeFeature = async (operation: string, method: 'POST' | 'PATCH', path: string, body: Raw) => readAs(operation, polarFeature(await call(operation, { method, path, body })))
  const limitRequest = async (operation: string, discountId: string, request: { method: 'GET' } | { method: 'PATCH', body: Raw }) => {
    const discount = await call<Raw>(operation, { ...request, path: `discounts/${id(discountId)}`, headers: { 'polar-version': DISCOUNT_LIMIT_API_VERSION } })
    return num(discount?.max_redemptions_per_customer)
  }

  return {
    catalog: {
      list: () => everyPolarPage(call, { operation: 'product list', path: 'products/', read: polarProduct }),
      upsert: async ({ id: productId, ...product }) => {
        const trial = trialOf(product)
        const answer = productId
          ? await call('product update', { method: 'PATCH', path: `products/${id(productId)}`, body: { ...productBody(product), trial_interval: trial?.interval ?? null, trial_interval_count: trial?.count ?? null } })
          : await call('product creation', { method: 'POST', path: 'products/', body: newProductBody(product) })
        return readAs('product write', polarProduct(answer))
      },
      // Polar replaces a product's prices with the ones an update lists: each it has is named again, a metered one too, so none is archived.
      update: async (productId, { trial, addPrices = [], archived }) => {
        const held = addPrices.length > 0 ? await call<Raw>('product read', { method: 'GET', path: `products/${id(productId)}` }) : undefined
        if (held && !Array.isArray(held.prices)) throw new ProviderAnswerError('polar', 'product read')
        const kept = ((held?.prices ?? []) as Raw[]).filter(price => price.is_archived !== true).map(price => ({ id: price.id }))
        return readAs('product update', polarProduct(await call('product update', {
          method: 'PATCH',
          path: `products/${id(productId)}`,
          body: {
            ...(trial === undefined ? {} : { trial_interval: trial?.interval ?? null, trial_interval_count: trial?.count ?? null }),
            ...(archived === undefined ? {} : { is_archived: archived }),
            ...(held ? { prices: [...kept, ...addPrices.map(fixedPrice)] } : {}),
          },
        })))
      },
      archive: async (productId) => {
        await call('product archive', { method: 'PATCH', path: `products/${id(productId)}`, body: { is_archived: true } })
      },
    },
    meters: {
      list: () => everyPolarPage(call, { operation: 'meter list', path: 'meters/', read: polarMeter }),
      create: async ({ key, eventName, property }) => readAs('meter creation', polarMeter(await call('meter creation', {
        method: 'POST',
        path: 'meters/',
        body: {
          name: key,
          filter: { conjunction: 'and', clauses: [{ property: 'name', operator: 'eq', value: eventName }] },
          aggregation: property ? { func: 'sum', property } : { func: 'count' },
          metadata: tagged(key),
        },
      }))),
      // By the day: Polar counts whole the first and the last bucket a window touches, whatever the interval, and refuses over 366 days of these.
      total: async (meterId, { from, until }) => {
        const read = await call<Raw>('meter total', { method: 'GET', path: `meters/${id(meterId)}/quantities`, query: { start_timestamp: new Date(from).toISOString(), end_timestamp: new Date(until - 1).toISOString(), interval: 'day' } })
        return readAs('meter total', num(read?.total))
      },
    },
    // Polar's benefits.
    features: {
      list: () => everyPolarPage(call, { operation: 'feature list', path: 'benefits/', read: polarFeature }),
      upsert: async ({ id: featureId, key, description, kind, metadata }) => {
        const tags = tagged(key, metadata)
        if (featureId) return writeFeature('feature update', 'PATCH', `benefits/${id(featureId)}`, { type: kind === 'note' ? 'custom' : 'feature_flag', description, metadata: tags })
        const base = { description: description ?? key, metadata: tags }
        try {
          return await writeFeature('feature creation', 'POST', 'benefits/', { ...base, type: 'feature_flag', properties: {} })
        }
        catch (refused) {
          // An older organization may lack the flag kind: the generic one lands instead. Where that is refused too, the first refusal says why.
          if (!(refused instanceof BillingHttpError) || refused.retryable) throw refused
          return writeFeature('feature creation', 'POST', 'benefits/', { ...base, type: 'custom', properties: { note: null } }).catch(() => {
            throw refused
          })
        }
      },
      attach: async (productId, featureIds) => {
        await call('product features', { method: 'POST', path: `products/${id(productId)}/benefits`, body: { benefits: featureIds } })
      },
    },
    discounts: {
      list: () => everyPolarPage(call, { operation: 'discount list', path: 'discounts/', read: polarDiscount }),
      upsert: async ({ id: discountId, ...discount }) => {
        const answer = discountId
          ? await call('discount update', { method: 'PATCH', path: `discounts/${id(discountId)}`, body: { ...discountBody(discount), ...(discount.metadata ? { metadata: tagged(discount.key, discount.metadata) } : {}) } })
          : await call('discount creation', { method: 'POST', path: 'discounts/', body: newDiscountBody(discount) })
        return readAs('discount write', polarDiscount(answer))
      },
      archive: async (discountId) => {
        await call('discount removal', { method: 'DELETE', path: `discounts/${id(discountId)}` })
      },
      customerLimit: discountId => limitRequest('discount limit read', discountId, { method: 'GET' }),
      setCustomerLimit: (discountId, limit) => limitRequest('discount limit update', discountId, { method: 'PATCH', body: { max_redemptions_per_customer: limit } }),
    },
    account: {
      read: async () => readAs('organization read', polarAccount(await readOrganization())),
      // Polar takes each settings object whole: read again, so what the merchant set beside these stays.
      update: async ({ oneTrialPerCustomer, emails }) => {
        const organization = await readOrganization()
        const switched = Object.entries(emails ?? {}).map(([name, on]) => [POLAR_EMAILS[name as ProviderEmail], on])
        await call('organization update', {
          method: 'PATCH',
          path: `organizations/${id(readAs('organization read', str(organization.id)))}`,
          body: {
            ...(oneTrialPerCustomer === undefined ? {} : { subscription_settings: { ...organization.subscription_settings as Raw, prevent_trial_abuse: oneTrialPerCustomer } }),
            ...(switched.length > 0 ? { customer_email_settings: { ...organization.customer_email_settings as Raw, ...Object.fromEntries(switched) } } : {}),
          },
        })
      },
    },
    organization: {
      read: async () => readAs('organization read', polarOrganization(await readOrganization())),
    },
    checkoutFields: {
      list: () => everyPolarPage(call, { operation: 'checkout field list', path: 'custom-fields/', read: polarCheckoutField }),
      create: async ({ key, type, slug, name, options }) => readAs('checkout field creation', polarCheckoutField(await call('checkout field creation', {
        method: 'POST',
        path: 'custom-fields/',
        body: { type, slug, name, properties: type === 'select' ? { options: options ?? [] } : {}, metadata: tagged(key) },
      }))),
    },
    checkoutLinks: {
      list: () => everyPolarPage(call, { operation: 'checkout link list', path: 'checkout-links/', read: polarCheckoutLink }),
    },
  }
}
