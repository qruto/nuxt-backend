import type { createModels } from './models'

// The JSON the provider's API sends: the fake's models in the API's own
// snake_case form, ISO dates and no `undefined`. The package's readers read
// them back (the backend's adapter, the CLI's fetch client), which is the
// drift check: test/unit/polar-fake.test.ts makes every call the package
// makes against them.

type Models = ReturnType<typeof createModels>
type Built<Name extends keyof Models> = ReturnType<Models[Name]>

/** One page of a list. */
interface Page<Item> {
  items: Item[]
  pagination: { totalCount: number, maxPage: number }
}

/** What an answer the fake builds in place holds: a few fields, no builder of its own. */
type Answer = Record<string, unknown>

/** Every wire shape the fake provider answers or posts, by name, and the model it is built from. */
export interface WireModels {
  'benefit': Built<'benefit'>
  'benefit-grant': Built<'benefitGrant'>
  'checkout': Built<'checkout'>
  'checkout-link': Answer
  'checkout-public': Built<'checkoutPublic'>
  'checkout-confirmed': Built<'checkoutPublic'> & { status: string, customerSessionToken: string | null }
  'customer': Built<'customer'>
  'customer-session': Built<'session'>
  'customer-state': Built<'customerState'>
  'custom-field': Built<'customField'>
  'discount': Built<'discount'>
  'dispute': Built<'dispute'>
  'events-ingested': { inserted: number, duplicates: number }
  'member': Built<'member'>
  'meter': Built<'meter'>
  'order': Built<'order'>
  'order-invoice': { url: string }
  'organization': Built<'organization'>
  'product': Built<'product'>
  'refund': Built<'refund'>
  'subscription': Built<'subscription'>
  'user-event': Built<'userEvent'>
  'webhook-endpoint': Built<'endpoint'>
  'webhook-delivery': Built<'delivery'>
  'benefits': Page<Built<'benefit'>>
  'checkout-links': Page<Answer>
  'customers': Page<Built<'customer'>>
  'custom-fields': Page<Built<'customField'>>
  'discounts': Page<Built<'discount'>>
  'events': Page<Built<'userEvent'>>
  'members': Page<Built<'member'>>
  'meters': Page<Built<'meter'>>
  'orders': Page<Built<'order'>>
  'organizations': Page<Built<'organization'>>
  'products': Page<Built<'product'>>
  'refunds': Page<Built<'refund'>>
  'subscriptions': Page<Built<'subscription'>>
  'webhook-endpoints': Page<Built<'endpoint'>>
  'webhook-deliveries': Page<Built<'delivery'>>
}

export type WireName = keyof WireModels

export type WireInput<Name extends WireName> = WireModels[Name]

/** Records whose own keys are data (metadata keys, product ids, currencies): their keys stay as they are. */
const DATA_RECORDS = new Set(['metadata', 'customFieldData', 'customerMetadata', 'paymentProcessorMetadata', 'benefitMetadata', 'prices', 'amounts'])

const snakeKey = (key: string) => key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)

/** A model as the provider writes it: snake_case keys, ISO dates, no `undefined`. */
export function snakeCase(value: unknown, record = false): unknown {
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(entry => snakeCase(entry))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .map(([key, entry]) => [record ? key : snakeKey(key), snakeCase(entry, !record && DATA_RECORDS.has(key) && !Array.isArray(entry))]))
}

/** A model as the provider's API would send it. */
export function toWire<Name extends WireName>(_name: Name, value: WireInput<Name>): unknown {
  return snakeCase(value)
}
