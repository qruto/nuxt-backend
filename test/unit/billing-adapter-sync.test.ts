import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Catalog } from '#hub/catalog'
import { adapterGiftProducts, adapterProducts, syncAdapterCatalog } from '../../src/cli/billing/adapter-sync'
import { adapterOf, catalogProductOf } from '../../src/convex/billing/adapter'
import { deliveryCatalogOf } from '../../src/convex/billing/ledger-cycle'
import type { BillingProvider, ProductWrite, ProviderProduct, WebhookEndpoint } from '../../src/convex/billing/providers/provider'
import type { HeldDiscount } from '../../src/convex/billing/providers/objects'
import type { ProviderIds } from '../../src/cli/billing/provider'
import { STRIPE_WEBHOOK_EVENTS } from '../../src/convex/billing/providers/stripe/index'

// `billing sync` on Stripe, Dodo and Creem, against a fake provider catalog:
// nothing here reaches a provider.

const CATALOG: Catalog = {
  currency: 'usd',
  meters: { credits: {} },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 30 } },
    pro: { name: 'Pro', prices: { usd: { month: 1200, year: 12000 }, eur: { month: 1100 } }, trial: { interval: 'week', count: 2 }, credits: { meter: 'credits', units: 400 } },
    legacy: { name: 'Legacy', prices: { month: 900 }, retired: true },
  },
  packs: { credits100: { name: '100 credits', price: { usd: 500, eur: 450 }, credits: { meter: 'credits', units: 100 } } },
}

afterEach(() => vi.unstubAllGlobals())

/** A provider catalog in memory: what it holds, and each write it took. */
function fakeProvider(held: ProviderProduct[] = [], webhooks = true, endpoint: WebhookEndpoint | null = null) {
  const writes: string[] = []
  let next = 0
  const client = {
    catalog: {
      list: async () => held.map(product => ({ ...product })),
      upsert: async (product: Omit<ProviderProduct, 'id' | 'archived'> & { id?: string }) => {
        const id = product.id ?? `prod_${++next}`
        writes.push(`upsert ${product.key} ${id}`)
        return { ...product, id, archived: false }
      },
      archive: async (id: string) => void writes.push(`archive ${id}`),
    },
    ...(webhooks
      ? { webhooks: {
          find: async () => endpoint,
          ensure: async (url: string) => (writes.push(`webhook ${url}`), { id: endpoint?.id ?? 'we_1', secret: endpoint ? null : 'whsec_made_up' }),
        } }
      : {}),
  } as unknown as BillingProvider
  return { client, writes }
}

const options = (provider: 'stripe' | 'dodo' | 'creem', extra: { dryRun?: boolean, adopt?: Record<string, string>, webhookUrl?: string, previous?: ProviderIds } = {}) =>
  ({ rootDir: '.', environment: 'sandbox' as const, accessToken: 'test_key', dryRun: false, adopt: {}, provider, ...extra })

describe('what the catalog sells on a provider of one currency a product', () => {
  it('is each paid price still sold and each pack, in the catalog\'s currency, none with a trial: the checkout carries it', () => {
    expect(adapterProducts(CATALOG, 'dodo')).toEqual([
      { key: 'pro', name: 'Pro', interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null },
      { key: 'pro:year', name: 'Pro', interval: 'year', prices: [{ currency: 'usd', amount: 12000 }], trialDays: null },
      { key: 'credits100', name: '100 credits', interval: null, prices: [{ currency: 'usd', amount: 500 }], trialDays: null },
    ])
  })
})

/** The catalog with pro offered as a gift for 3 and 12 months, and the retired plan for one (never made). */
const GIFTED: Catalog = {
  ...CATALOG,
  plans: { ...CATALOG.plans, pro: { ...CATALOG.plans!.pro!, gift: { months: [12, 3] } } },
}

describe('a plan\'s gift products on a provider of one currency a product', () => {
  it('is one one-time product per length, at the months\' price in the catalog\'s currency, the yearly price for 12', () => {
    expect(adapterGiftProducts(GIFTED, 'dodo')).toEqual([
      { plan: 'pro', months: 3, wanted: { key: 'pro-gift-3', name: 'Pro (3 months, gift)', interval: null, prices: [{ currency: 'usd', amount: 3600 }], trialDays: null } },
      { plan: 'pro', months: 12, wanted: { key: 'pro-gift-12', name: 'Pro (12 months, gift)', interval: null, prices: [{ currency: 'usd', amount: 12000 }], trialDays: null } },
    ])
    expect(adapterGiftProducts({ ...GIFTED, plans: { ...GIFTED.plans, pro: { ...GIFTED.plans!.pro!, gift: { months: [1] } } } }, 'dodo').map(({ wanted }) => wanted.name)).toEqual(['Pro (1 month, gift)'])
  })

  it('is nothing on Creem, and nothing for a catalog with no gift or a reverse trial alone', () => {
    expect(adapterGiftProducts(GIFTED, 'creem')).toEqual([])
    expect(adapterGiftProducts(CATALOG, 'stripe')).toEqual([])
    expect(adapterGiftProducts({ ...CATALOG, plans: { ...CATALOG.plans, pro: { ...CATALOG.plans!.pro!, trial: { count: 14, pass: true } } } }, 'dodo')).toEqual([])
  })
})

describe('what the catalog sells on Stripe, whose price takes several currencies', () => {
  it('is each price in every currency the catalog names, its own first, with the tax treatment it says', () => {
    const inclusive: Catalog = { ...CATALOG, currency: 'eur', plans: { ...CATALOG.plans, pro: { ...CATALOG.plans!.pro!, taxBehavior: 'inclusive' } } }
    const products = adapterProducts(inclusive, 'stripe')
    expect(products.find(({ key }) => key === 'pro')!.prices).toEqual([{ currency: 'eur', amount: 1100, taxBehavior: 'inclusive' }, { currency: 'usd', amount: 1200, taxBehavior: 'inclusive' }])
    expect(products.find(({ key }) => key === 'pro:year')!.prices).toEqual([{ currency: 'usd', amount: 12000, taxBehavior: 'inclusive' }])
    expect(products.find(({ key }) => key === 'credits100')!.prices).toEqual([{ currency: 'eur', amount: 450 }, { currency: 'usd', amount: 500 }])
    expect(adapterGiftProducts(GIFTED, 'stripe').map(({ wanted }) => wanted.prices)).toEqual([
      [{ currency: 'usd', amount: 3600 }, { currency: 'eur', amount: 3300 }],
      [{ currency: 'usd', amount: 12000 }, { currency: 'eur', amount: 13200 }],
    ])
  })

  it('counts a product without a tax code as drift, and one with its own as in line', async () => {
    const held = (taxCode: string | null): ProviderProduct => ({ id: 'price_1', key: 'credits100', name: '100 credits', archived: false, interval: null, prices: [{ currency: 'usd', amount: 500 }, { currency: 'eur', amount: 450 }], trialDays: null, taxCode })
    const packs: Catalog = { ...CATALOG, plans: {} }
    const { log } = await syncAdapterCatalog(packs, options('stripe', { dryRun: true }), fakeProvider([held(null)]).client)
    expect(log).toEqual([{ action: 'would-update', kind: 'product', key: 'credits100', id: 'price_1', note: 'no tax code' }])
    expect((await syncAdapterCatalog(packs, options('stripe'), fakeProvider([held('txcd_10103000')]).client)).log).toEqual([{ action: 'exists', kind: 'product', key: 'credits100', id: 'price_1' }])
  })

  it('counts a missing currency, and a tax treatment the price does not have, as drift', async () => {
    const pro: ProviderProduct = { id: 'price_pro', key: 'pro', name: 'Pro', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null }
    const inclusive: Catalog = { ...CATALOG, plans: { ...CATALOG.plans, pro: { ...CATALOG.plans!.pro!, taxBehavior: 'inclusive' } } }
    const noteOf = async (catalog: Catalog, product: ProviderProduct) => (await syncAdapterCatalog(catalog, options('stripe', { dryRun: true }), fakeProvider([product]).client)).log.find(entry => entry.key === 'pro')
    expect(await noteOf(CATALOG, pro)).toMatchObject({ action: 'would-update', note: expect.stringContaining('price 1200 usd') })
    const both: ProviderProduct = { ...pro, prices: [{ currency: 'usd', amount: 1200 }, { currency: 'eur', amount: 1100 }] }
    expect(await noteOf(CATALOG, both)).toMatchObject({ action: 'exists' })
    expect(await noteOf(inclusive, both)).toMatchObject({ action: 'would-update', note: 'tax the account\'s setting' })
    expect(await noteOf(inclusive, { ...both, prices: both.prices.map(price => ({ ...price, taxBehavior: 'inclusive' as const })) })).toMatchObject({ action: 'exists' })
  })
})

describe('the catalog\'s discounts on a provider that holds them', () => {
  const PROMOTED: Catalog = {
    ...CATALOG,
    discounts: { stay: { name: 'Stay', percentOff: 30, duration: { months: 3 }, perCustomer: 1, startsAt: '2026-01-01', products: { plans: ['pro'], interval: 'month' } } },
  }
  /** A provider with a discounts API in memory, whose every change makes a new object, as Stripe's does, and whose discounts take no `missing` term. */
  function promoting(missing: BillingProvider['discounts']['missing'] = ['startsAt']) {
    const { client, writes } = fakeProvider()
    const held: HeldDiscount[] = []
    const discounts: BillingProvider['discounts'] = {
      list: async () => [...held],
      upsert: async ({ id, metadata = {}, ...terms }) => {
        const before = held.find(discount => discount.id === id)
        const made = { startsAt: null, endsAt: null, code: null, amountOff: null, percentOff: null, months: null, maxRedemptions: null, perCustomer: null, redemptions: 0, createdAt: 0, managed: true, ...before, ...terms, metadata, id: `coupon_${writes.length}` } as HeldDiscount
        if (before) held.splice(held.indexOf(before), 1)
        held.push(made)
        writes.push(`discount ${terms.key} ${made.id}`)
        return made
      },
      remove: async (id) => {
        held.splice(held.findIndex(discount => discount.id === id), 1)
        writes.push(`remove ${id}`)
      },
      missing,
    }
    return { client: { ...client, discounts } as BillingProvider, writes }
  }

  /** The same provider at a later sync: the fake lists no product it made, so each write answers the id it had. */
  const keeping = (client: BillingProvider, ids: ProviderIds): BillingProvider => ({ ...client, catalog: { ...client.catalog, upsert: async product => ({ ...product, id: ids.products[product.key]!, archived: false }) as ProviderProduct } })

  it('makes them on the products\' ids, after the products, with the limit per customer, and records the id a change answers', async () => {
    const { client, writes } = promoting()
    const first = await syncAdapterCatalog(PROMOTED, options('stripe'), client)
    const made = first.ids.discounts!.stay!
    expect(writes.at(-1)).toBe(`discount stay ${made.id}`)
    expect(made).toMatchObject({ name: 'Stay', percentOff: 30, duration: 'repeating', months: 3, productIds: [first.ids.products.pro] })
    // A start already past has no field at Stripe, and is no difference.
    expect(made).not.toHaveProperty('startsAt')
    expect((await client.discounts.list())[0]).toMatchObject({ id: made.id, perCustomer: 1 })
    const ends: Catalog = { ...PROMOTED, discounts: { stay: { ...PROMOTED.discounts!.stay!, endsAt: '2030-01-01' } } }
    const second = await syncAdapterCatalog(ends, options('stripe', { previous: first.ids }), keeping(client, first.ids))
    const replaced = second.ids.discounts!.stay!
    expect(replaced.id).not.toBe(made.id)
    expect(second.log.find(entry => entry.kind === 'discount' && entry.action === 'updated')).toMatchObject({ key: 'stay', id: replaced.id })
  })

  it('refuses one that starts later, and one it could not sell, before anything is written', async () => {
    const { client, writes } = promoting()
    const later: Catalog = { ...PROMOTED, discounts: { stay: { ...PROMOTED.discounts!.stay!, startsAt: new Date(Date.now() + 86_400_000) } } }
    await expect(syncAdapterCatalog(later, options('stripe'), client)).rejects.toThrow('starts later')
    const nameless: Catalog = { ...PROMOTED, discounts: { stay: { ...PROMOTED.discounts!.stay!, name: '' } } }
    await expect(syncAdapterCatalog(nameless, options('stripe'), client)).rejects.toThrow('needs a `name`')
    expect(writes).toEqual([])
  })

  it('keeps an end in whole seconds, so a sync later finds nothing to change', async () => {
    const { client, writes } = promoting()
    const ends: Catalog = { ...PROMOTED, discounts: { stay: { ...PROMOTED.discounts!.stay!, endsAt: '2030-01-01T23:59:59.999Z' } } }
    const first = await syncAdapterCatalog(ends, options('stripe'), client)
    expect(first.ids.discounts!.stay!.endsAt).toBe('2030-01-01T23:59:59.000Z')
    await syncAdapterCatalog(ends, options('stripe', { previous: first.ids }), keeping(client, first.ids))
    expect(writes.filter(write => write.startsWith('discount'))).toHaveLength(1)
  })

  it('leaves one that has ended as it is: its code went off with it, and Stripe makes none for it again', async () => {
    const { client, writes } = promoting()
    const ends: Catalog = { ...PROMOTED, discounts: { stay: { ...PROMOTED.discounts!.stay!, code: 'STAY', endsAt: '2030-01-01' } } }
    const first = await syncAdapterCatalog(ends, options('stripe'), client)
    const held = (await client.discounts!.list()).map(discount => ({ ...discount, code: null }))
    const later = { ...keeping(client, first.ids), discounts: { ...client.discounts!, list: async () => held } }
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-01-02') })
    const second = await syncAdapterCatalog(ends, options('stripe', { previous: first.ids }), later).finally(() => vi.useRealTimers())
    // The warning says that a public code has no total limit, at every sync.
    expect(second.log.filter(entry => entry.kind === 'discount').map(entry => entry.action)).toEqual(['warn', 'exists'])
    expect(writes.filter(write => write.startsWith('discount'))).toHaveLength(1)
  })

  it('leaves out one that ended before it was made, and refuses to move a running one\'s end into the past', async () => {
    const { client, writes } = promoting()
    const ended: Catalog = { ...PROMOTED, discounts: { stay: { ...PROMOTED.discounts!.stay!, endsAt: '2026-02-01' } } }
    const result = await syncAdapterCatalog(ended, options('stripe'), client)
    expect(result.log.find(entry => entry.kind === 'discount')).toMatchObject({ action: 'warn', key: 'stay' })
    expect(writes.some(write => write.startsWith('discount'))).toBe(false)
    const running = await syncAdapterCatalog(PROMOTED, options('stripe'), client)
    await expect(syncAdapterCatalog(ended, options('stripe', { previous: running.ids }), client)).rejects.toThrow('retired: true')
  })

  it('sends a later start where the provider takes one, and says what a provider has no limit for', async () => {
    const later: Catalog = { ...PROMOTED, discounts: { stay: { ...PROMOTED.discounts!.stay!, startsAt: '2099-01-01T00:00:00.500Z' } } }
    const dodo = promoting([])
    const { ids, log } = await syncAdapterCatalog(later, options('dodo'), dodo.client)
    expect(ids.discounts!.stay).toMatchObject({ startsAt: '2099-01-01T00:00:00.000Z' })
    expect(log.filter(entry => entry.kind === 'discount').map(entry => entry.action)).toEqual(['created'])
    const creem = promoting(['startsAt', 'perCustomer'])
    await expect(syncAdapterCatalog(later, options('creem'), creem.client)).rejects.toThrow('creem starts one once it is made')
    const without = await syncAdapterCatalog(PROMOTED, options('creem'), creem.client)
    expect(without.log).toContainEqual({ action: 'warn', kind: 'discount', key: 'stay', note: expect.stringContaining('no limit per customer') })
    expect((await creem.client.discounts.list())[0]!.perCustomer).toBeNull()
    // Nothing the provider lacks is a difference at the next sync.
    const again = await syncAdapterCatalog(PROMOTED, options('creem', { previous: without.ids }), keeping(creem.client, without.ids))
    expect(again.log.filter(entry => entry.kind === 'discount').map(entry => entry.action)).toEqual(['warn', 'exists'])
  })

  it('takes a fixed amount in the one currency a provider sells in, and leaves out a discount for what it does not sell', async () => {
    const two: Catalog = {
      ...CATALOG,
      currency: 'usd',
      packs: { ...CATALOG.packs, euros: { name: 'Euros', price: { eur: 500 }, credits: { meter: 'credits', units: 100 } } },
      discounts: {
        five: { name: 'Five off', amountOff: { USD: 500, eur: 450 }, duration: 'once', products: { plans: ['pro'], interval: 'month' } },
        abroad: { name: 'Abroad', amountOff: { eur: 100 }, duration: 'once', products: { packs: ['euros'] } },
      },
    }
    const { client } = promoting([])
    const { ids, log } = await syncAdapterCatalog(two, options('dodo'), client)
    expect(ids.discounts).toEqual({ five: expect.objectContaining({ amountOff: { usd: 500 } }) })
    expect(log).toContainEqual({ action: 'warn', kind: 'discount', key: 'abroad', note: 'is for nothing the provider sells: left out' })
  })

  it('refuses on a dry run what the provider would refuse, for a new one and for a changed one', async () => {
    const { client, writes } = promoting()
    const { ids } = await syncAdapterCatalog(PROMOTED, options('creem'), client)
    const asked: unknown[] = []
    const check: BillingProvider['discounts']['check'] = async (held, { key, id, endsAt }) => {
      asked.push([key, held?.id, id, endsAt])
      throw new TypeError(`${key} is used up`)
    }
    const held = adapterProducts(CATALOG, 'creem').map(product => ({ ...product, id: ids.products[product.key]!, archived: false }) as ProviderProduct)
    const dry: BillingProvider = { ...client, catalog: { ...client.catalog, list: async () => held }, discounts: { ...client.discounts, check } }
    const madeSoFar = [...writes]
    const ends: Catalog = { ...PROMOTED, discounts: { stay: { ...PROMOTED.discounts!.stay!, endsAt: '2030-01-01' } } }
    await expect(syncAdapterCatalog(ends, options('creem', { dryRun: true, previous: ids }), dry)).rejects.toThrow('stay is used up')
    const more: Catalog = { ...PROMOTED, discounts: { more: { ...PROMOTED.discounts!.stay! } } }
    await expect(syncAdapterCatalog(more, options('creem', { dryRun: true, previous: ids }), dry)).rejects.toThrow('more is used up')
    const { id } = ids.discounts!.stay!
    expect(asked).toEqual([['stay', id, id, Date.UTC(2030, 0, 1)], ['more', undefined, undefined, null]])
    expect(writes).toEqual(madeSoFar)
    // Nothing to change is nothing to refuse.
    const same = await syncAdapterCatalog(PROMOTED, options('creem', { dryRun: true, previous: ids }), dry)
    expect(same.log.filter(entry => entry.kind === 'discount')).toEqual([expect.objectContaining({ action: 'exists', key: 'stay' })])
  })

  it('deletes a retired one where the provider cannot keep it ended, and says so', async () => {
    const { client, writes } = promoting()
    const { ids } = await syncAdapterCatalog(PROMOTED, options('creem'), client)
    const retired: Catalog = { ...PROMOTED, discounts: { stay: { ...PROMOTED.discounts!.stay!, retired: true } } }
    const { ids: after, log } = await syncAdapterCatalog(retired, options('creem', { previous: ids }), keeping(client, ids))
    expect(writes.at(-1)).toBe(`remove ${ids.discounts!.stay!.id}`)
    expect(after).not.toHaveProperty('discounts')
    expect(log).toContainEqual({ action: 'archived', kind: 'discount', key: 'stay', id: ids.discounts!.stay!.id, note: expect.stringMatching(/^deleted/) })
  })
})

describe('syncAdapterCatalog', () => {
  it('makes a plan\'s gift products and lists them under passes, outside products, and archives nothing', async () => {
    const { client, writes } = fakeProvider()
    const result = await syncAdapterCatalog(GIFTED, options('stripe'), client)
    expect(writes).toEqual(['upsert pro prod_1', 'upsert pro:year prod_2', 'upsert credits100 prod_3', 'upsert pro-gift-3 prod_4', 'upsert pro-gift-12 prod_5'])
    expect(result.ids.passes).toEqual({ pro: { months: { 3: 'prod_4', 12: 'prod_5' } } })
    expect(result.ids.products).not.toHaveProperty('pro-gift-3')
    expect(result.ids).not.toHaveProperty('gifts')
    // A second run finds them by key and writes nothing.
    const again = fakeProvider([
      { id: 'prod_g3', key: 'pro-gift-3', name: 'Pro (3 months, gift)', archived: false, interval: null, prices: [{ currency: 'usd', amount: 3600 }], trialDays: null },
      { id: 'prod_g12', key: 'pro-gift-12', name: 'Pro (12 months, gift)', archived: false, interval: null, prices: [{ currency: 'usd', amount: 12000 }], trialDays: null },
    ])
    const second = await syncAdapterCatalog(GIFTED, options('dodo'), again.client)
    expect(again.writes.filter(write => write.includes('gift'))).toEqual([])
    expect(second.ids.passes).toEqual({ pro: { months: { 3: 'prod_g3', 12: 'prod_g12' } } })
  })

  it('makes no gift product on Creem, and no pass product for a reverse trial on any provider', async () => {
    const creem = fakeProvider()
    const result = await syncAdapterCatalog(GIFTED, options('creem'), creem.client)
    expect(creem.writes.some(write => write.includes('gift'))).toBe(false)
    expect(result.ids).not.toHaveProperty('passes')
    const reverse: Catalog = { ...CATALOG, plans: { ...CATALOG.plans, pro: { ...CATALOG.plans!.pro!, trial: { count: 14, pass: true } } } }
    const stripe = fakeProvider()
    const trial = await syncAdapterCatalog(reverse, options('stripe'), stripe.client)
    expect(stripe.writes.some(write => write.includes('pass'))).toBe(false)
    expect(trial.ids).not.toHaveProperty('passes')
  })

  it('refuses a gift the catalog cannot sell, before anything is written', async () => {
    const { client, writes } = fakeProvider()
    const noFree: Catalog = { ...GIFTED, plans: { pro: GIFTED.plans!.pro! } }
    await expect(syncAdapterCatalog(noFree, options('dodo'), client)).rejects.toThrow('needs a free plan for a pass to return to')
    expect(writes).toEqual([])
  })

  it('says why the provider refused a product, not only its status', async () => {
    vi.stubGlobal('fetch', async (_url: URL, init?: RequestInit) => init?.method === 'POST'
      ? Response.json({ status: 400, message: 'billing_period required for payment_type of recurring' }, { status: 400 })
      : Response.json({ items: [], pagination: { next_page: null } }))
    await expect(syncAdapterCatalog(CATALOG, options('creem'))).rejects.toThrow('billing_period required for payment_type of recurring')
  })

  it('creates what is missing, archives a retired plan\'s product, and returns the ids by catalog key', async () => {
    const legacy: ProviderProduct = { id: 'prod_legacy', key: 'legacy', name: 'Legacy', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 900 }], trialDays: null }
    const { client, writes } = fakeProvider([legacy])
    const result = await syncAdapterCatalog(CATALOG, options('dodo'), client)
    // The retired plan's product stays under its key: its subscribers still read their plan.
    expect(result.ids.products).toEqual({ 'pro': 'prod_1', 'pro:year': 'prod_2', 'credits100': 'prod_3', 'legacy': 'prod_legacy' })
    expect(writes).toEqual(['upsert pro prod_1', 'upsert pro:year prod_2', 'upsert credits100 prod_3', 'archive prod_legacy'])
    expect(result.log.map(entry => `${entry.action} ${entry.key}`)).toEqual(['created pro', 'created pro:year', 'created credits100', 'archived legacy'])
  })

  it('leaves a product that matches alone, brings a drifted one in line, and takes the id the provider answers', async () => {
    const pro: ProviderProduct = { id: 'price_old', key: 'pro', name: 'Pro', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1000 }], trialDays: null }
    const year: ProviderProduct = { id: 'price_year', key: 'pro:year', name: 'Pro', archived: false, interval: 'year', prices: [{ currency: 'usd', amount: 12000 }], trialDays: null }
    const { client, writes } = fakeProvider([pro, year])
    const result = await syncAdapterCatalog(CATALOG, options('stripe'), client)
    expect(result.log.find(entry => entry.key === 'pro:year')).toMatchObject({ action: 'exists', id: 'price_year' })
    expect(result.log.find(entry => entry.key === 'pro')).toMatchObject({ action: 'updated', note: 'price 1000 usd' })
    expect(writes).toContain('upsert pro price_old')
  })

  it('counts a product\'s own trial as drift, and takes it off: it would run for every buyer, a used trial or not', async () => {
    const year: ProviderProduct = { id: 'prod_year', key: 'pro:year', name: 'Pro', archived: false, interval: 'year', prices: [{ currency: 'usd', amount: 12000 }], trialDays: 14 }
    const { client, writes } = fakeProvider([year])
    const result = await syncAdapterCatalog(CATALOG, options('creem'), client)
    expect(result.log.find(entry => entry.key === 'pro:year')).toMatchObject({ action: 'updated', note: 'trial 14 days' })
    expect(writes).toContain('upsert pro:year prod_year')
  })

  it('adopts a product by id, and on a dry run writes nothing', async () => {
    const mine: ProviderProduct = { id: 'prod_mine', key: null, name: 'Pro', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null }
    const { client, writes } = fakeProvider([mine])
    const result = await syncAdapterCatalog(CATALOG, options('dodo', { dryRun: true, adopt: { pro: 'prod_mine' }, webhookUrl: 'https://app.example.com/billing/events' }), client)
    expect(writes).toEqual([])
    // It would take the catalog key, so the next run finds it by key.
    expect(result.log[0]).toMatchObject({ action: 'would-update', key: 'pro', note: 'key none' })
    expect(result.log.map(entry => entry.action)).toEqual(['would-update', 'would-create', 'would-create', 'would-create'])
    expect(result.ids.products).toEqual({ pro: 'prod_mine' })
    expect(result.webhook).toBeUndefined()
  })

  it('refuses an adopted id the provider does not list, before it makes a second product', async () => {
    const { client, writes } = fakeProvider()
    await expect(syncAdapterCatalog(CATALOG, options('stripe', { adopt: { pro: 'prod_typo' } }), client)).rejects.toThrow('stripe lists no product to adopt for pro=prod_typo, so nothing was written. It takes a price id (price_…), not the product\'s (prod_…)')
    expect(writes).toEqual([])
  })

  it('leaves a product billed in another period alone, and refuses one that stands for a catalog key', async () => {
    const quarterly: ProviderProduct = { id: 'prod_quarter', key: null, name: 'Support', archived: false, interval: null, otherPeriod: 'every three months', prices: [{ currency: 'usd', amount: 9000 }], trialDays: null }
    const beside = fakeProvider([quarterly])
    expect((await syncAdapterCatalog(CATALOG, options('creem'), beside.client)).log.every(entry => entry.action === 'created')).toBe(true)
    // By the catalog's key, or adopted: it would charge the monthly price every three months.
    for (const [held, adopt] of [[{ ...quarterly, key: 'pro' }, {}], [quarterly, { pro: 'prod_quarter' }]] as const) {
      const { client, writes } = fakeProvider([held])
      await expect(syncAdapterCatalog(CATALOG, options('creem', { adopt }), client)).rejects.toThrow('pro is prod_quarter there, billed every three months (creem)')
      expect(writes).toEqual([])
    }
  })

  it('refuses a plan and a pack of one key: a checkout of the plan would sell the pack', async () => {
    const { client, writes } = fakeProvider()
    await expect(syncAdapterCatalog({ ...CATALOG, packs: { pro: CATALOG.packs!.credits100! } }, options('dodo'), client)).rejects.toThrow('plans.pro and packs.pro share a key')
    expect(writes).toEqual([])
  })

  it('makes the webhook endpoint where the API can, and says to add it in the dashboard on Creem', async () => {
    const url = 'https://app.example.com/billing/events'
    const stripe = await syncAdapterCatalog(CATALOG, options('stripe', { webhookUrl: url }), fakeProvider().client)
    expect(stripe.webhook).toEqual({ id: 'we_1', secret: 'whsec_made_up', created: true })
    const creem = await syncAdapterCatalog(CATALOG, options('creem', { webhookUrl: url }), fakeProvider([], false).client)
    expect(creem.webhook).toBeUndefined()
    expect(creem.log.at(-1)).toMatchObject({ action: 'warn', kind: 'webhook', note: expect.stringContaining('dashboard') })
  })

  it('reads the endpoint the provider holds on a dry run, so billing check finds no difference in it', async () => {
    const url = 'https://app.example.com/billing/events'
    const held: WebhookEndpoint = { id: 'we_9', enabled: true, events: [...STRIPE_WEBHOOK_EVENTS], secret: null }
    const { client, writes } = fakeProvider([], true, held)
    const dry = await syncAdapterCatalog(CATALOG, options('stripe', { dryRun: true, webhookUrl: url }), client)
    expect(dry.log.at(-1)).toEqual({ action: 'exists', kind: 'webhook', key: url, id: 'we_9' })
    expect(writes).toEqual([])
    const off = await syncAdapterCatalog(CATALOG, options('stripe', { dryRun: true, webhookUrl: url }), fakeProvider([], true, { ...held, enabled: false, events: STRIPE_WEBHOOK_EVENTS.slice(1) }).client)
    expect(off.log.at(-1)).toMatchObject({ action: 'would-update', kind: 'webhook', id: 'we_9', note: expect.stringContaining(`turned off at the provider, so it receives nothing; not subscribed to ${STRIPE_WEBHOOK_EVENTS[0]}`) })
  })

  it('keeps an endpoint it found, and reports its secret only where the provider reveals it', async () => {
    const url = 'https://app.example.com/billing/events'
    const { client, writes } = fakeProvider([], true, { id: 'we_9', enabled: true, events: [...STRIPE_WEBHOOK_EVENTS], secret: null })
    const result = await syncAdapterCatalog(CATALOG, options('stripe', { webhookUrl: url }), client)
    expect(result.webhook).toEqual({ id: 'we_9', secret: undefined, created: false })
    expect(result.log.at(-1)).toEqual({ action: 'exists', kind: 'webhook', key: url, id: 'we_9' })
    expect(writes).toContain(`webhook ${url}`)
  })

  it('finds its own product by the id the last sync wrote, where another app in the same account has one of the same key', async () => {
    const pro: ProviderProduct = { id: 'prod_theirs', key: 'pro', name: 'Pro, the other app\'s', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 5000 }], trialDays: null }
    const { client, writes } = fakeProvider([pro, { ...pro, id: 'prod_ours', name: 'Pro', prices: [{ currency: 'usd', amount: 1200 }] }])
    const { ids } = await syncAdapterCatalog(CATALOG, { ...options('dodo'), previous: { products: { pro: 'prod_ours' }, meters: {} } }, client)
    expect(ids.products.pro).toBe('prod_ours')
    expect(writes.filter(write => write.startsWith('upsert pro '))).toEqual([])
  })

  it('keeps a retired plan\'s ids, a sync later too, so its subscribers keep their plan, its features and credits (review of A3b1)', async () => {
    const legacy: ProviderProduct = { id: 'price_legacy', key: 'legacy', name: 'Legacy', archived: true, interval: 'month', prices: [{ currency: 'usd', amount: 900 }], trialDays: null }
    const first = await syncAdapterCatalog(CATALOG, options('stripe'), fakeProvider([legacy]).client)
    expect(first.ids.products.legacy).toBe('price_legacy')
    // The provider no longer lists it: the map the last sync wrote still has it.
    const second = await syncAdapterCatalog(CATALOG, { ...options('stripe'), previous: first.ids }, fakeProvider([]).client)
    expect(second.ids.products.legacy).toBe('price_legacy')
    const adapter = adapterOf({ catalog: CATALOG, products: { sandbox: { stripe: second.ids } } }, 'stripe', 'sandbox', 'k')!
    expect(catalogProductOf(adapter.catalog, adapter.ids, 'price_legacy')).toMatchObject({ kind: 'plan', key: 'legacy', interval: 'month' })
    expect(adapter.products.find(row => row.id === 'price_legacy')).toMatchObject({ archived: true, key: 'legacy' })
  })

  it('keeps the id a Stripe price change replaced as superseded, read as the same plan, with its credits, never sold (review of A3b1)', async () => {
    const pro: ProviderProduct = { id: 'price_old', key: 'pro', name: 'Pro', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1000 }], trialDays: null }
    const { client } = fakeProvider([pro])
    // Stripe answers a new price for a changed amount.
    const stripe = { ...client, catalog: { ...client.catalog, upsert: async (product: ProductWrite & { id?: string }) => ({ ...product, id: product.id === 'price_old' ? 'price_new' : `price_${product.key}`, archived: false }) } } as BillingProvider
    const first = await syncAdapterCatalog(CATALOG, options('stripe'), stripe)
    expect(first.ids.products.pro).toBe('price_new')
    expect(first.ids.superseded).toEqual({ price_old: 'pro' })
    // The next run lists the new price only, and carries the old one forward from the map.
    const second = await syncAdapterCatalog(CATALOG, { ...options('stripe'), previous: first.ids }, fakeProvider(adapterProducts(CATALOG, 'stripe').map(product => ({ ...product, prices: product.prices as ProviderProduct['prices'], id: first.ids.products[product.key]!, archived: false }))).client)
    expect(second.ids.superseded).toEqual({ price_old: 'pro' })
    const adapter = adapterOf({ catalog: CATALOG, products: { sandbox: { stripe: second.ids } } }, 'stripe', 'sandbox', 'k')!
    expect(catalogProductOf(adapter.catalog, adapter.ids, 'price_old')).toMatchObject({ kind: 'plan', key: 'pro', interval: 'month' })
    const old = adapter.products.find(row => row.id === 'price_old')
    expect(old).toMatchObject({ archived: true, key: 'pro' })
    const { features, quotas, credits } = adapter.products.find(row => row.id === 'price_new')!
    expect(old).toMatchObject({ features, quotas, credits })
    expect(deliveryCatalogOf(adapter, undefined).credits.filter(grant => grant.productId === 'price_old' || grant.productId === 'price_new').map(grant => grant.units)).toEqual([400, 400])
    // Not for sale: only the new price is the key's.
    expect(adapter.ids.products?.pro).toBe('price_new')
    expect(Object.values(adapter.ids.products ?? {})).not.toContain('price_old')
  })

  it('keeps a yearly price the catalog dropped for its subscribers, with their credits, a sync later too', async () => {
    const monthly: Catalog = { ...CATALOG, plans: { ...CATALOG.plans, pro: { ...CATALOG.plans!.pro!, prices: { month: 1200 } } } }
    const both = await syncAdapterCatalog(CATALOG, options('dodo'), fakeProvider().client)
    const year = both.ids.products['pro:year']!
    const made = adapterProducts(CATALOG, 'dodo').map(product => ({ ...product, prices: product.prices as ProviderProduct['prices'], trialDays: null, id: both.ids.products[product.key]!, archived: false }))
    const first = await syncAdapterCatalog(monthly, options('dodo', { previous: both.ids }), fakeProvider(made).client)
    expect(first.ids.products).not.toHaveProperty('pro:year')
    // The provider lists what the first two made.
    const listed = adapterProducts(monthly, 'dodo').map(product => ({ ...product, prices: product.prices as ProviderProduct['prices'], trialDays: null, id: first.ids.products[product.key]!, archived: false }))
    const { ids } = await syncAdapterCatalog(monthly, options('dodo', { previous: first.ids }), fakeProvider(listed).client)
    expect(ids.superseded).toMatchObject({ [year]: 'pro:year' })
    const adapter = adapterOf({ catalog: monthly, products: { sandbox: { dodo: ids } } }, 'dodo', 'sandbox', 'k')!
    expect(catalogProductOf(adapter.catalog, adapter.ids, year)).toMatchObject({ kind: 'plan', key: 'pro', interval: 'year' })
    // A year of credits with the order, and one month of them with a trial's.
    expect(deliveryCatalogOf(adapter, undefined).credits.find(grant => grant.productId === year)).toMatchObject({ units: 4800, monthUnits: 400 })
    // A key sold again is no longer superseded.
    const back = await syncAdapterCatalog(CATALOG, options('dodo', { previous: ids, adopt: { 'pro:year': year } }), fakeProvider([{ id: year, key: 'pro:year', name: 'Pro', archived: false, interval: 'year', prices: [{ currency: 'usd', amount: 12000 }], trialDays: null }]).client)
    expect(back.ids.products['pro:year']).toBe(year)
    expect(back.ids.superseded ?? {}).not.toHaveProperty(year)
  })

  it('leaves a Stripe price it replaced on sale, a second sync too: the deployed app sells it until the new map is deployed', async () => {
    const price = (id: string, key: string | null, amount: number): ProviderProduct => ({ id, key, name: 'Pro', archived: false, interval: 'month', prices: [{ currency: 'usd', amount }], trialDays: null })
    const replacing = fakeProvider([price('price_old', 'pro', 1000)])
    const stripe = { ...replacing.client, catalog: { ...replacing.client.catalog, upsert: async (product: ProductWrite) => ({ ...product, id: `price_${product.key}`, archived: false }) } } as BillingProvider
    const first = await syncAdapterCatalog(CATALOG, options('stripe'), stripe)
    expect(first.ids.superseded).toEqual({ price_old: 'pro' })
    expect(replacing.writes).toEqual([])
    const listed = [price('price_old', null, 1000), price('price_pro', 'pro', 1200)]
    const dry = await syncAdapterCatalog(CATALOG, options('stripe', { previous: first.ids, dryRun: true }), fakeProvider(listed).client)
    expect(dry.log.filter(entry => entry.action === 'would-archive')).toEqual([])
    const next = fakeProvider(listed)
    const second = await syncAdapterCatalog(CATALOG, options('stripe', { previous: first.ids }), next.client)
    expect(next.writes).not.toContain('archive price_old')
    expect(second.ids.products.pro).toBe('price_pro')
    expect(second.ids.superseded).toMatchObject({ price_old: 'pro' })
  })

  it('says on a dry run that a Stripe price change makes a new id and keeps existing subscribers on the old price (review of A3b1)', async () => {
    const pro: ProviderProduct = { id: 'price_old', key: 'pro', name: 'Pro', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1000 }], trialDays: null }
    const stripe = await syncAdapterCatalog(CATALOG, options('stripe', { dryRun: true }), fakeProvider([pro]).client)
    expect(stripe.log.find(entry => entry.key === 'pro')!.note).toMatch(/^price 1000 usd; a new price makes a new id: existing subscribers stay on the old price/)
    const dodo = await syncAdapterCatalog(CATALOG, options('dodo', { dryRun: true }), fakeProvider([{ ...pro, id: 'pdt_pro' }]).client)
    expect(dodo.log.find(entry => entry.key === 'pro')!.note).toBe('price 1000 usd')
  })

  it('writes the catalog key onto a product it adopts, the same product kept, so the next run finds it by key (review of A3b1)', async () => {
    const mine: ProviderProduct = { id: 'pdt_mine', key: null, name: 'Pro', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null }
    const { client, writes } = fakeProvider([mine])
    const result = await syncAdapterCatalog(CATALOG, options('dodo', { adopt: { pro: 'pdt_mine' } }), client)
    expect(writes[0]).toBe('upsert pro pdt_mine')
    expect(result.ids.products.pro).toBe('pdt_mine')
    expect(result.ids.superseded).toBeUndefined()
  })
})
