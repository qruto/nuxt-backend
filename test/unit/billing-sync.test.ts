import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { collectBillingFindings, readBillingOrganizationState, syncBillingCatalog, type BillingOrganizationState } from '../../src/cli/billing'
import { BILLING_WEBHOOK_PROVISION_EVENTS } from '#hub/catalog'
import { POLAR_READ_EVENTS } from '../../src/convex/billing/providers/polar/read'
import type { Catalog } from '#hub/catalog'
import { polarProvider } from '../../src/cli/billing/provider'
import type { PolarProvider } from '../../src/convex/billing/providers/polar/index'
import type { WebhookEndpoint } from '../../src/convex/billing/providers/provider'
import { BillingHttpError, ProviderAnswerError } from '../../src/convex/billing/providers/types'
import { polarWire } from '../fixtures/polar-wire'

/** Polar's catalog API, a mock a call: what the package's adapter sends, and what each answers. */
const wire = polarWire({ pro: 'Pro', credits500: '500 credits' })
const { benefitsCreate, benefitsList, checkoutLinksList, customFieldsCreate, customFieldsList, metersCreate, metersList, organizationsListOrganizations, productsCreate, productsList, productsUpdate, productsUpdateBenefits } = wire

const emptyPage = { ok: true, value: { result: { items: [], pagination: { maxPage: 1 } } } }
const page = (items: unknown[]) => ({ ok: true, value: { result: { items, pagination: { maxPage: 1 } } } })

const catalog: Catalog = {
  meters: { credits: {} },
  plans: {
    pro: { name: 'Pro', prices: { month: 2900 }, credits: { meter: 'credits', units: 500 }, features: ['priority_support'] },
  },
  packs: {
    credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 } },
  },
  features: { priority_support: { description: 'Priority support' } },
}

const options = { rootDir: '/tmp/x', provider: 'polar' as const, environment: 'sandbox' as const, accessToken: 'tok', dryRun: false, adopt: {} }

/** The Polar adapter's webhook side, holding `held` (none by default): its secret is shown as `ensure` makes `wh_1`, and as `rotateSecret` makes a new one. */
function polarWebhooks(held: WebhookEndpoint | null = null) {
  const find = vi.fn(async () => held)
  const ensure = vi.fn(async () => ({ id: held?.id ?? 'wh_1', secret: held ? null : 'whsec_new' }))
  const rotateSecret = vi.fn(async () => ({ secret: 'whsec_reset' }))
  const provider = polarProvider(options)
  return { find, ensure, rotateSecret, provider: { ...provider, rotateSecret, webhooks: { ...provider.webhooks, find, ensure } } satisfies PolarProvider }
}

/** The endpoint as a sync leaves it, and as Polar shows it: without its secret. */
const asWanted: WebhookEndpoint = { id: 'wh_1', enabled: true, events: [...BILLING_WEBHOOK_PROVISION_EVENTS], secret: null }

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', wire.fetch)
  vi.mocked(organizationsListOrganizations).mockResolvedValue(page([{ defaultPresentmentCurrency: 'usd' }]) as never)
  vi.mocked(metersList).mockResolvedValue(emptyPage as never)
  vi.mocked(benefitsList).mockResolvedValue(emptyPage as never)
  vi.mocked(customFieldsList).mockResolvedValue(emptyPage as never)
  vi.mocked(productsList).mockResolvedValue(emptyPage as never)
  vi.mocked(checkoutLinksList).mockResolvedValue(emptyPage as never)
})

afterEach(() => void vi.unstubAllGlobals())

describe('syncBillingCatalog', () => {
  it('creates meters, feature benefits and products with managed tags, and no credit benefit: the credit ledger grants credits', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    let benefitCount = 0
    vi.mocked(benefitsCreate).mockImplementation((async () => ({ ok: true, value: { id: `ben_${++benefitCount}` } })) as never)
    let productCount = 0
    vi.mocked(productsCreate).mockImplementation((async () => ({ ok: true, value: { id: `prod_${++productCount}` } })) as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    const result = await syncBillingCatalog(catalog, options)

    // Sum meter by default, filtering on the event name (= catalog key).
    expect(metersCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: 'credits',
      aggregation: { func: 'sum', property: 'amount' },
      filter: { conjunction: 'and', clauses: [{ property: 'name', operator: 'eq', value: 'credits' }] },
      metadata: { managedBy: 'nuxt-backend', key: 'credits' },
    }))
    // The feature, and no credit grant: a plan's and a pack's credits are the ledger's.
    expect(vi.mocked(benefitsCreate).mock.calls.map(([payload]) => payload.type)).toEqual(['feature_flag'])
    expect(productsCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Pro',
      recurringInterval: 'month',
      prices: [{ amountType: 'fixed', priceAmount: 2900, priceCurrency: 'usd' }],
    }))
    expect(productsCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: '500 credits',
      recurringInterval: null,
    }))
    // The plan carries its feature alone, and the pack nothing.
    expect(productsUpdateBenefits).toHaveBeenCalledTimes(1)
    expect(productsUpdateBenefits).toHaveBeenCalledWith({ id: 'prod_1', productBenefitsUpdate: { benefits: ['ben_1'] } })
    expect(result.ids.meters.credits).toEqual({ meterId: 'mtr_1', eventName: 'credits', property: 'amount' })
    expect(Object.keys(result.ids.products)).toEqual(['pro', 'credits500'])
    // The packs, by key: what a gift may buy.
    expect(result.ids.packs).toEqual(['credits500'])
  })

  it('makes no gift twin beside a pack: a gift buys the pack itself', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockImplementation((async (payload: { metadata: { key: string } }) => ({ ok: true, value: { id: `prod_${payload.metadata.key}` } })) as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    const result = await syncBillingCatalog(catalog, options)

    expect(vi.mocked(productsCreate).mock.calls.map(([payload]) => (payload.metadata as { key: string }).key)).toEqual(['pro', 'credits500'])
    expect(result.ids).not.toHaveProperty('gifts')
    // A catalog key that was a twin's is no longer refused: nothing derives it.
    await expect(syncBillingCatalog({ ...catalog, features: { ...catalog.features, 'credits500-gift': { description: 'Free key' } } }, { ...options, dryRun: true })).resolves.toBeDefined()
  })

  it('makes a plan\'s gift products per length and no pass product, and lists them under passes', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockImplementation((async (payload: { metadata: { key: string } }) => ({ ok: true, value: { id: `prod_${payload.metadata.key}` } })) as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
    const gifted: Catalog = {
      ...catalog,
      plans: { free: { name: 'Free', prices: { month: 0 } }, pro: { ...catalog.plans!.pro!, gift: { months: [3] }, trial: { count: 14, pass: true } } },
    }

    const result = await syncBillingCatalog(gifted, options)

    const keys = vi.mocked(productsCreate).mock.calls.map(([payload]) => (payload.metadata as { key: string }).key)
    expect(keys).toContain('pro-gift-3')
    expect(keys).not.toContain('pro-pass')
    expect(productsCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Pro (3 months, gift)',
      recurringInterval: null,
      prices: [{ amountType: 'fixed', priceAmount: 8700, priceCurrency: 'usd' }],
      visibility: 'private',
      metadata: { managedBy: 'nuxt-backend', key: 'pro-gift-3', giftOf: 'pro', giftMonths: 3 },
    }))
    // A reverse trial needs no product, and none carries the trial.
    expect(result.ids.passes).toEqual({ pro: { months: { 3: 'prod_pro-gift-3' } } })
    expect(result.ids.products).not.toHaveProperty('pro-gift-3')
  })

  it('a failed list request surfaces as the adapter\'s refusal, with what the provider said', async () => {
    metersList.mockResolvedValue({ ok: false, error: { statusCode: 401, message: 'invalid token' } })
    const failure = await syncBillingCatalog(catalog, options).catch((cause: unknown) => cause)
    expect(failure).toMatchObject({ provider: 'polar', statusCode: 401, detail: 'invalid token' })
    expect((failure as Error).message).toContain('meter list')
    expect((failure as Error).message).toContain('{"error":"refused","detail":"invalid token"}')
  })

  it('a list request that never reached the provider surfaces as a refusal too', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('socket hang up')))
    await expect(syncBillingCatalog(catalog, options)).rejects.toMatchObject({ provider: 'polar', statusCode: 0, message: '[nuxt-backend] polar refused meter list (HTTP 0): socket hang up' })
  })

  it('is idempotent: a second run finds everything by tag and creates nothing', async () => {
    vi.mocked(metersList).mockResolvedValue(page([{ id: 'mtr_1', metadata: { managedBy: 'nuxt-backend', key: 'credits' } }]) as never)
    vi.mocked(benefitsList).mockResolvedValue(page([
      { id: 'ben_f', metadata: { managedBy: 'nuxt-backend', key: 'priority_support' } },
    ]) as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'prod_pro', recurringInterval: 'month', benefits: [{ id: 'ben_f' }], metadata: { managedBy: 'nuxt-backend', key: 'pro', interval: 'month' } },
      { id: 'prod_pack', benefits: [], metadata: { managedBy: 'nuxt-backend', key: 'credits500' } },
    ]) as never)

    const result = await syncBillingCatalog(catalog, options)

    expect(metersCreate).not.toHaveBeenCalled()
    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(productsCreate).not.toHaveBeenCalled()
    expect(result.ids.products).toEqual({ pro: 'prod_pro', credits500: 'prod_pack' })
    expect(result.ids.plans).toEqual({ pro: { month: 'prod_pro' } })
    expect(result.log.every(entry => entry.action === 'exists')).toBe(true)
  })

  /** A store a sync before the credit ledger made: each product carries the package's credit grant, and the pro plan a merchant's own credit benefit too. */
  const creditedStore = () => {
    const credit = (id: string, key: string) => ({ id, type: 'meter_credit', properties: { units: 500, rollover: false, meterId: 'mtr_1' }, metadata: { managedBy: 'nuxt-backend', key } })
    const own = { id: 'ben_own', type: 'meter_credit', properties: { units: 50, rollover: true, meterId: 'mtr_1' }, metadata: { campaign: 'launch' } }
    vi.mocked(metersList).mockResolvedValue(page([{ id: 'mtr_1', metadata: { managedBy: 'nuxt-backend', key: 'credits' } }]) as never)
    vi.mocked(benefitsList).mockResolvedValue(page([
      { id: 'ben_f', type: 'feature_flag', metadata: { managedBy: 'nuxt-backend', key: 'priority_support' } },
      credit('ben_p', 'pro-credits'),
      credit('ben_c', 'credits500-credits'),
      own,
    ]) as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'prod_pro', recurringInterval: 'month', benefits: [credit('ben_p', 'pro-credits'), { id: 'ben_f', type: 'feature_flag', metadata: { managedBy: 'nuxt-backend', key: 'priority_support' } }, own], metadata: { managedBy: 'nuxt-backend', key: 'pro', interval: 'month' } },
      { id: 'prod_pack', benefits: [credit('ben_c', 'credits500-credits')], metadata: { managedBy: 'nuxt-backend', key: 'credits500' } },
    ]) as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
  }

  it('detaches the credit benefits the package attached, from each product, and lists each: a merchant\'s own stays', async () => {
    creditedStore()
    const result = await syncBillingCatalog(catalog, options)

    // Each product keeps everything but the package's credit grant, the merchant's own credit benefit included.
    expect(productsUpdateBenefits).toHaveBeenCalledWith({ id: 'prod_pro', productBenefitsUpdate: { benefits: ['ben_f', 'ben_own'] } })
    expect(productsUpdateBenefits).toHaveBeenCalledWith({ id: 'prod_pack', productBenefitsUpdate: { benefits: [] } })
    expect(productsUpdateBenefits).toHaveBeenCalledTimes(2)
    expect(result.log.filter(entry => entry.action === 'detached')).toEqual([
      { action: 'detached', kind: 'feature', key: 'pro-credits', id: 'ben_p', note: 'from product pro: the credit ledger grants these credits' },
      { action: 'detached', kind: 'feature', key: 'credits500-credits', id: 'ben_c', note: 'from product credits500: the credit ledger grants these credits' },
    ])
    // Nothing is created, and the detached benefits stay at the provider, said to grant nothing.
    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(result.log.filter(entry => entry.action === 'drift').map(entry => [entry.key, entry.note])).toEqual([
      ['pro-credits', expect.stringMatching(/^a credit grant of the package's, on none of the products this app sells/)],
      ['credits500-credits', expect.stringMatching(/^a credit grant of the package's, on none of the products this app sells/)],
    ])
    // A second run finds nothing left to detach.
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'prod_pro', recurringInterval: 'month', benefits: [{ id: 'ben_f', type: 'feature_flag', metadata: { managedBy: 'nuxt-backend', key: 'priority_support' } }, { id: 'ben_own', type: 'meter_credit', metadata: { campaign: 'launch' } }], metadata: { managedBy: 'nuxt-backend', key: 'pro', interval: 'month' } },
      { id: 'prod_pack', benefits: [], metadata: { managedBy: 'nuxt-backend', key: 'credits500' } },
    ]) as never)
    vi.mocked(productsUpdateBenefits).mockClear()
    const again = await syncBillingCatalog(catalog, options)
    expect(productsUpdateBenefits).not.toHaveBeenCalled()
    expect(again.log.some(entry => entry.action === 'detached')).toBe(false)
  })

  it('lists each credit benefit it would detach on a dry run, and changes nothing', async () => {
    creditedStore()
    const result = await syncBillingCatalog(catalog, { ...options, dryRun: true })

    expect(productsUpdateBenefits).not.toHaveBeenCalled()
    expect(result.log.filter(entry => entry.action === 'would-detach').map(entry => [entry.key, entry.id, entry.note])).toEqual([
      ['pro-credits', 'ben_p', 'from product pro: the credit ledger grants these credits'],
      ['credits500-credits', 'ben_c', 'from product credits500: the credit ledger grants these credits'],
    ])
  })

  it('reports an existing meter whose aggregation or event name no longer matches', async () => {
    // The worst silent drift: a catalog that says `count` against a meter that
    // sums a property nobody sends. Credits are granted, spends ingest, and
    // the provider's balance never moves.
    vi.mocked(metersList).mockResolvedValue(page([
      {
        id: 'mtr_live',
        aggregation: { func: 'sum', property: 'amount' },
        filter: { conjunction: 'and', clauses: [{ property: 'name', operator: 'eq', value: 'credits' }] },
        metadata: { managedBy: 'nuxt-backend', key: 'credits' },
      },
    ]) as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_1' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    const result = await syncBillingCatalog({ ...catalog, meters: { credits: { aggregation: 'count' } } }, options)

    const meter = result.log.find(entry => entry.kind === 'meter' && entry.key === 'credits')
    expect(meter?.action).toBe('drift')
    expect(meter?.note).toContain('aggregates by sum of \'amount\', catalog says count')
    expect(metersCreate).not.toHaveBeenCalled()
  })

  it('stays quiet when the live meter matches the catalog', async () => {
    vi.mocked(metersList).mockResolvedValue(page([
      {
        id: 'mtr_live',
        aggregation: { func: 'count' },
        filter: { conjunction: 'and', clauses: [{ property: 'name', operator: 'eq', value: 'credits' }] },
        metadata: { managedBy: 'nuxt-backend', key: 'credits' },
      },
    ]) as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_1' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    const result = await syncBillingCatalog({ ...catalog, meters: { credits: { aggregation: 'count', unit: { one: 'page', other: 'pages' } } } }, options)

    expect(result.log.find(entry => entry.kind === 'meter' && entry.key === 'credits')?.action).toBe('exists')
    // The unit the labels say goes to the generated map, and nowhere at the provider.
    expect(result.ids.meters.credits).toEqual({ meterId: 'mtr_live', eventName: 'credits', unit: { one: 'page', other: 'pages' } })
  })

  it('reports an existing product whose name or price no longer matches the catalog', async () => {
    // The provider's prices are immutable once a product exists, so a catalog
    // edit cannot be pushed — but silently logging "exists" would let the
    // catalog stop describing what customers see.
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsList).mockResolvedValue(page([
      // Tagged before plans had intervals: found by its key and its billing interval.
      { id: 'prod_pro', name: 'Pro', recurringInterval: 'month', prices: [{ amountType: 'fixed', priceAmount: 1900 }], metadata: { managedBy: 'nuxt-backend', key: 'pro' } },
      { id: 'prod_pack', name: 'Credit Pack 500', prices: [{ amountType: 'fixed', priceAmount: 2000 }], metadata: { managedBy: 'nuxt-backend', key: 'credits500' } },
      { id: 'prod_gift', name: '500 credits (gift)', prices: [{ amountType: 'fixed', priceAmount: 2000 }], metadata: { managedBy: 'nuxt-backend', key: 'credits500-gift' } },
    ]) as never)

    const result = await syncBillingCatalog(catalog, options)

    const pro = result.log.find(entry => entry.kind === 'product' && entry.key === 'pro')
    expect(pro?.action).toBe('drift')
    expect(pro?.note).toContain('priced 1900, catalog says 2900')
    const pack = result.log.find(entry => entry.kind === 'product' && entry.key === 'credits500')
    expect(pack?.action).toBe('drift')
    expect(pack?.note).toContain('named "Credit Pack 500", catalog says "500 credits"')
    // Both keep their ids: the map still points at the live products.
    expect(result.ids.products).toMatchObject({ pro: 'prod_pro', credits500: 'prod_pack' })
    expect(productsCreate).not.toHaveBeenCalled()
  })

  it('stays quiet when an existing product still matches the catalog', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'prod_pro', name: 'Pro', recurringInterval: 'month', prices: [{ amountType: 'fixed', priceAmount: 2900 }], metadata: { managedBy: 'nuxt-backend', key: 'pro' } },
    ]) as never)

    const result = await syncBillingCatalog(catalog, options)

    expect(result.log.find(entry => entry.kind === 'product' && entry.key === 'pro')?.action).toBe('exists')
  })

  it('adopts existing products as-is: recorded, benefits untouched', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_new' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    const result = await syncBillingCatalog(catalog, { ...options, adopt: { pro: 'prod_existing' } })

    expect(result.ids.products.pro).toBe('prod_existing')
    // Only the pack was created; the adopted plan got no benefit attachment.
    expect(productsCreate).toHaveBeenCalledTimes(1)
    expect(vi.mocked(productsUpdateBenefits).mock.calls.every(([args]) => (args as { id: string }).id !== 'prod_existing')).toBe(true)
  })

  it('dry run plans without creating and skips id recording', async () => {
    const webhooks = polarWebhooks()
    const result = await syncBillingCatalog(catalog, { ...options, dryRun: true, webhookUrl: 'https://x.convex.site/billing/events' }, webhooks.provider)

    expect(metersCreate).not.toHaveBeenCalled()
    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(productsCreate).not.toHaveBeenCalled()
    expect(webhooks.ensure).not.toHaveBeenCalled()
    expect(result.log.filter(entry => entry.action === 'would-create').length).toBeGreaterThanOrEqual(5)
  })

  it('reports drift for managed remote objects no longer in the catalog', async () => {
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'prod_old', metadata: { managedBy: 'nuxt-backend', key: 'legacy-plan' } },
    ]) as never)
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_new' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    const result = await syncBillingCatalog(catalog, options)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'drift', key: 'legacy-plan' }))
  })

  it('provisions the webhook endpoint once and returns its secret', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_x' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
    const url = 'https://x.convex.site/billing/events'

    const none = polarWebhooks()
    const first = await syncBillingCatalog(catalog, { ...options, webhookUrl: url }, none.provider)
    expect(none.ensure).toHaveBeenCalledWith(url, BILLING_WEBHOOK_PROVISION_EVENTS)
    expect(first.webhook).toEqual({ id: 'wh_1', secret: 'whsec_new', created: true })

    // Found by URL the next time, and left alone, as it is what the sync wants: the deployment keeps the secret it has.
    const held = polarWebhooks(asWanted)
    const second = await syncBillingCatalog(catalog, { ...options, webhookUrl: url }, held.provider)
    expect(second.webhook).toEqual({ id: 'wh_1', secret: undefined, created: false })
    expect(second.log).toContainEqual({ action: 'exists', kind: 'webhook', key: url, id: 'wh_1' })
    expect(held.ensure).not.toHaveBeenCalled()
    expect(held.rotateSecret).not.toHaveBeenCalled()
  })

  it('makes an endpoint that exists a new secret for a deployment that takes one, as Polar shows none it has', async () => {
    const url = 'https://x.convex.site/billing/events'
    const held = polarWebhooks(asWanted)
    const note = expect.stringContaining('a new signing secret for the deployment')

    // A dry run says so, and resets nothing.
    const planned = await syncBillingCatalog(catalog, { ...options, dryRun: true, webhookUrl: url, webhookTakesSecret: true }, held.provider)
    expect(planned.log).toContainEqual({ action: 'would-update', kind: 'webhook', key: url, id: 'wh_1', note })
    expect(held.rotateSecret).not.toHaveBeenCalled()

    const result = await syncBillingCatalog(catalog, { ...options, webhookUrl: url, webhookTakesSecret: true }, held.provider)
    expect(result.log).toContainEqual({ action: 'updated', kind: 'webhook', key: url, id: 'wh_1', note })
    expect(result.webhook).toEqual({ id: 'wh_1', secret: 'whsec_reset', created: false, reset: true })
    expect(held.rotateSecret).toHaveBeenCalledExactlyOnceWith('wh_1')
    expect(held.ensure).not.toHaveBeenCalled()

    // An answer without the secret is one the sync reports, and a refusal ends it.
    held.rotateSecret.mockRejectedValueOnce(new ProviderAnswerError('polar', 'webhook secret rotation'))
    const unseen = await syncBillingCatalog(catalog, { ...options, webhookUrl: url, webhookTakesSecret: true }, held.provider)
    expect(unseen.webhook).toEqual({ id: 'wh_1', secret: undefined, created: false, reset: true })
    held.rotateSecret.mockRejectedValueOnce(new BillingHttpError('polar', 'webhook secret rotation', 403))
    await expect(syncBillingCatalog(catalog, { ...options, webhookUrl: url, webhookTakesSecret: true }, held.provider)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('moves an endpoint whose payloads come in an older API version', async () => {
    const url = 'https://x.convex.site/billing/events'
    const held = polarWebhooks({ ...asWanted, outdated: { from: '2026-04', to: '2026-10' } })
    const result = await syncBillingCatalog(catalog, { ...options, webhookUrl: url }, held.provider)
    expect(result.log).toContainEqual({ action: 'updated', kind: 'webhook', key: url, id: 'wh_1', note: 'its payloads come in API version 2026-04, not 2026-10' })
    expect(held.ensure).toHaveBeenCalledWith(url, BILLING_WEBHOOK_PROVISION_EVENTS)
    expect(held.rotateSecret).not.toHaveBeenCalled()
  })

  it('says a dry run would turn a disabled endpoint back on, and holds no secret then', async () => {
    const url = 'https://x.convex.site/billing/events'
    const webhooks = polarWebhooks({ id: 'wh_1', enabled: false, events: [...BILLING_WEBHOOK_PROVISION_EVENTS], secret: null })

    const result = await syncBillingCatalog(catalog, { ...options, dryRun: true, webhookUrl: url }, webhooks.provider)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'would-update', kind: 'webhook', note: expect.stringContaining('turned off') }))
    expect(result.webhook).toBeUndefined()
    expect(webhooks.ensure).not.toHaveBeenCalled()
  })

  it('turns a disabled endpoint back on and subscribes it to the events it misses', async () => {
    const url = 'https://x.convex.site/billing/events'
    const webhooks = polarWebhooks({ id: 'wh_1', enabled: false, events: ['order.paid'], secret: null })

    const result = await syncBillingCatalog(catalog, { ...options, webhookUrl: url }, webhooks.provider)

    expect(webhooks.ensure).toHaveBeenCalledWith(url, BILLING_WEBHOOK_PROVISION_EVENTS)
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'updated', kind: 'webhook', id: 'wh_1', note: expect.stringContaining('not subscribed to checkout.expired') }))
    expect(result.webhook).toEqual({ id: 'wh_1', secret: undefined, created: false })
  })

  it('creates no endpoint when told not to, and logs why in its place', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_x' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
    const url = 'https://x.convex.site/billing/events'

    const webhooks = polarWebhooks()
    const result = await syncBillingCatalog(catalog, { ...options, webhookUrl: url, webhookBlocked: 'not created: a secret is already there' }, webhooks.provider)

    expect(webhooks.ensure).not.toHaveBeenCalled()
    expect(result.webhook).toBeUndefined()
    expect(result.log).toContainEqual({ action: 'warn', kind: 'webhook', key: url, note: 'not created: a secret is already there' })
  })
})

describe('syncBillingCatalog — price currency', () => {
  beforeEach(() => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_x' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
  })

  it('follows the organization default presentment currency when the catalog does not pin one', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([{ defaultPresentmentCurrency: 'eur' }]) as never)

    const result = await syncBillingCatalog(catalog, options)

    expect(productsCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Pro',
      prices: [{ amountType: 'fixed', priceAmount: 2900, priceCurrency: 'eur' }],
    }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'exists', kind: 'currency', key: 'eur' }))
  })

  it('pins the catalog currency, lowercased, and refuses one the organization does not default to', async () => {
    await expect(syncBillingCatalog({ ...catalog, currency: 'GBP' }, options)).rejects.toThrow('the organization\'s default currency is usd, and plans.pro, packs.credits500 have no price in it')
    expect(productsCreate).not.toHaveBeenCalled()

    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([{ defaultPresentmentCurrency: 'gbp' }]) as never)
    await syncBillingCatalog({ ...catalog, currency: 'GBP' }, options)
    expect(productsCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: '500 credits',
      prices: [{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'gbp' }],
    }))
  })

  it('leaves the provider default and warns when the organization cannot be read', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue({ ok: false, error: new Error('403 Forbidden') } as never)

    const result = await syncBillingCatalog(catalog, options)

    expect(productsCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Pro',
      prices: [{ amountType: 'fixed', priceAmount: 2900 }],
    }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', kind: 'currency' }))
  })
})

describe('syncBillingCatalog — trials, usage prices, tax behaviour, custom fields', () => {
  const richCatalog: Catalog = {
    meters: { credits: {} },
    plans: {
      pro: {
        name: 'Pro',
        prices: { month: 2900 },
        trial: { interval: 'day', count: 14 },
        usage: [{ meter: 'credits', unitAmount: '0.05', cap: 5000 }],
        taxBehavior: 'inclusive',
        customFields: ['company'],
      },
    },
    packs: {
      credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 }, taxBehavior: 'exclusive' },
    },
    customFields: {
      company: { type: 'text', name: 'Company', required: true },
    },
  }

  beforeEach(() => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(customFieldsCreate).mockResolvedValue({ ok: true, value: { id: 'cf_1' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_x' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
  })

  it('maps a plan to the provider create payload: trial, metered price, tax behaviour, attached field', async () => {
    await syncBillingCatalog(richCatalog, options)

    expect(customFieldsCreate).toHaveBeenCalledWith({
      type: 'text',
      slug: 'company',
      name: 'Company',
      properties: {},
      metadata: { managedBy: 'nuxt-backend', key: 'company' },
    })
    expect(productsCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Pro',
      recurringInterval: 'month',
      // The trial rides on the product, the metered price alongside the fixed one.
      trialInterval: 'day',
      trialIntervalCount: 14,
      prices: [
        { amountType: 'fixed', priceAmount: 2900, priceCurrency: 'usd', taxBehavior: 'inclusive' },
        { amountType: 'metered_unit', meterId: 'mtr_1', unitAmount: '0.05', capAmount: 5000, priceCurrency: 'usd', taxBehavior: 'inclusive' },
      ],
      attachedCustomFields: [{ customFieldId: 'cf_1', required: true }],
    }))
  })

  it('leaves one-time packs without trial or metered prices, and carries their tax behaviour', async () => {
    await syncBillingCatalog(richCatalog, options)

    const pack = vi.mocked(productsCreate).mock.calls
      .map(([args]) => args as { name: string, prices: unknown[], trialInterval?: string })
      .find(args => args.name === '500 credits')!
    expect(pack.prices).toEqual([{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'usd', taxBehavior: 'exclusive' }])
    expect(pack.trialInterval).toBeUndefined()
  })

  it('defaults the trial count to one interval and omits absent options entirely', async () => {
    await syncBillingCatalog({ plans: { basic: { name: 'Basic', prices: { month: 900 }, trial: { interval: 'month' } } } }, options)

    expect(productsCreate).toHaveBeenCalledWith({
      name: 'Basic',
      description: undefined,
      recurringInterval: 'month',
      trialInterval: 'month',
      trialIntervalCount: 1,
      prices: [{ amountType: 'fixed', priceAmount: 900, priceCurrency: 'usd' }],
      metadata: { managedBy: 'nuxt-backend', key: 'basic', interval: 'month' },
    })
  })

  it('warns instead of pricing usage against a meter the catalog never declares', async () => {
    const result = await syncBillingCatalog({
      meters: { credits: {} },
      plans: { pro: { name: 'Pro', prices: { month: 2900 }, usage: [{ meter: 'tokens', unitAmount: 1 }] } },
    }, options)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', kind: 'product', key: 'pro', note: expect.stringContaining('tokens') }))
    expect(productsCreate).toHaveBeenCalledWith(expect.objectContaining({
      prices: [{ amountType: 'fixed', priceAmount: 2900, priceCurrency: 'usd' }],
    }))
  })

  it('warns instead of attaching a custom field the catalog never declares', async () => {
    const result = await syncBillingCatalog({
      plans: { pro: { name: 'Pro', prices: { month: 2900 }, customFields: ['vat'] } },
    }, options)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', kind: 'product', key: 'pro', note: expect.stringContaining('vat') }))
    expect(vi.mocked(productsCreate).mock.calls[0]![0]).not.toHaveProperty('attachedCustomFields')
  })

  it('creates a select field with its options and finds an existing one by tag next run', async () => {
    const selectCatalog: Catalog = {
      customFields: { plan_size: { type: 'select', options: [{ value: 's', label: 'Small' }] } },
    }
    await syncBillingCatalog(selectCatalog, options)
    expect(customFieldsCreate).toHaveBeenCalledWith(expect.objectContaining({
      type: 'select',
      slug: 'plan_size',
      name: 'plan_size',
      properties: { options: [{ value: 's', label: 'Small' }] },
    }))

    vi.mocked(customFieldsCreate).mockClear()
    vi.mocked(customFieldsList).mockResolvedValue(page([{ id: 'cf_9', metadata: { managedBy: 'nuxt-backend', key: 'plan_size' } }]) as never)
    const second = await syncBillingCatalog(selectCatalog, options)
    expect(customFieldsCreate).not.toHaveBeenCalled()
    expect(second.log).toContainEqual(expect.objectContaining({ action: 'exists', kind: 'checkout-field', key: 'plan_size', id: 'cf_9' }))
  })

  it('adopts an existing custom field as-is and attaches it by its provider id', async () => {
    const result = await syncBillingCatalog(richCatalog, { ...options, adopt: { company: 'cf_existing' } })

    expect(customFieldsCreate).not.toHaveBeenCalled()
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'adopted', kind: 'checkout-field', key: 'company', id: 'cf_existing' }))
    expect(productsCreate).toHaveBeenCalledWith(expect.objectContaining({
      attachedCustomFields: [{ customFieldId: 'cf_existing', required: true }],
    }))
  })

  it('keeps an adopted custom field adopted on the next run, which does not name it', async () => {
    const first = await syncBillingCatalog(richCatalog, { ...options, adopt: { company: 'cf_existing' } })
    expect(first.ids.checkoutFields).toEqual({ company: 'cf_existing' })
    vi.mocked(customFieldsList).mockResolvedValue(page([{ id: 'cf_existing', metadata: {} }]) as never)
    vi.mocked(customFieldsCreate).mockClear()
    const next = await syncBillingCatalog(richCatalog, { ...options, previous: first.ids })
    expect(customFieldsCreate).not.toHaveBeenCalled()
    expect(next.ids.checkoutFields).toEqual({ company: 'cf_existing' })
  })

  it('refuses a plan and a pack of one key, before the provider hears of it', async () => {
    const shared: Catalog = { plans: { pro: { name: 'Pro', prices: { month: 2900 } } }, packs: { pro: { name: 'Pro pack', price: 500, credits: { meter: 'credits', units: 10 } } } }
    await expect(syncBillingCatalog(shared, options)).rejects.toThrow('plans.pro and packs.pro share a key')
    expect(productsCreate).not.toHaveBeenCalled()
  })

  it('reports drift for a managed custom field whose key left the catalog', async () => {
    vi.mocked(customFieldsList).mockResolvedValue(page([{ id: 'cf_old', metadata: { managedBy: 'nuxt-backend', key: 'legacy' } }]) as never)

    const result = await syncBillingCatalog(richCatalog, options)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'drift', kind: 'checkout-field', key: 'legacy', id: 'cf_old' }))
  })

  it('skips the custom-field list call entirely when the catalog declares none', async () => {
    await syncBillingCatalog(catalog, options)
    expect(customFieldsList).not.toHaveBeenCalled()
  })
})

describe('syncBillingCatalog — native feature-flag benefits', () => {
  it('creates feature benefits as the provider feature-flag type, keeping the gate key in metadata', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_x' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    await syncBillingCatalog(catalog, options)

    expect(benefitsCreate).toHaveBeenCalledWith({
      type: 'feature_flag',
      description: 'Priority support',
      properties: {},
      metadata: { managedBy: 'nuxt-backend', key: 'priority_support' },
    })
  })

  it('falls back to the custom benefit — and says so — when the provider rejects the feature-flag type', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockImplementation((async (request: { type: string }) => (
      request.type === 'feature_flag'
        ? { ok: false, error: new Error('unknown benefit type') }
        : { ok: true, value: { id: 'ben_custom' } }
    )) as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_x' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    const result = await syncBillingCatalog({ features: { priority_support: { description: 'Priority support' } } }, options)

    expect(benefitsCreate).toHaveBeenCalledWith(expect.objectContaining({ type: 'custom', properties: { note: null } }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', kind: 'feature', key: 'priority_support', note: expect.stringContaining('refused a feature flag') }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'created', kind: 'feature', key: 'priority_support', id: 'ben_custom' }))
  })

  it('adopts an existing feature benefit untouched — no create of either type', async () => {
    vi.mocked(benefitsList).mockResolvedValue(page([
      { id: 'ben_legacy', type: 'custom', metadata: { managedBy: 'nuxt-backend', key: 'priority_support' } },
    ]) as never)

    const result = await syncBillingCatalog({ features: { priority_support: { description: 'Priority support' } } }, options)

    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'exists', kind: 'feature', key: 'priority_support', id: 'ben_legacy' }))
  })
})

const organizationPayload = {
  id: 'org_1',
  slug: 'acme',
  subscriptionSettings: {
    allowMultipleSubscriptions: false,
    prorationBehavior: 'invoice',
    benefitRevocationGracePeriod: 0,
    preventTrialAbuse: true,
    customerEmailsOff: [],
    allowCustomerUpdates: true,
  },
  customerPortalSettings: {
    usage: { show: true },
    subscription: { updateSeats: false, updatePlan: true, pause: false },
  },
  featureSettings: { memberModelEnabled: true },
}

const healthyState: BillingOrganizationState = {
  slug: 'acme',
  allowMultipleSubscriptions: false,
  prorationBehavior: 'invoice',
  benefitRevocationGracePeriod: 0,
  preventTrialAbuse: true,
  customerEmailsOff: [],
  portal: { updatePlan: true, pause: false },
  featureKindByKey: { priority_support: 'flag' },
  defaultCurrency: 'usd',
  productByKey: { 'pro': { visibility: 'public', prices: { usd: 2900 }, benefits: 1, benefitKeys: ['priority_support'] }, 'credits500': { visibility: 'public', prices: { usd: 2000 }, benefits: 0 }, 'credits500-gift': { visibility: 'private', prices: { usd: 2000 }, benefits: 0 } },
  checkoutLinks: [],
}

const statusOf = (findings: Array<{ id: string, status: string }>, id: string) => findings.find(finding => finding.id === id)?.status

describe('readBillingOrganizationState', () => {
  it('flattens the organization settings and the managed benefit types', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    vi.mocked(benefitsList).mockResolvedValue(page([
      { id: 'ben_f', type: 'custom', metadata: { managedBy: 'nuxt-backend', key: 'priority_support' } },
      { id: 'ben_other', type: 'custom', metadata: { managedBy: 'someone-else', key: 'ignored' } },
    ]) as never)

    const state = await readBillingOrganizationState({ provider: 'polar', accessToken: 'tok', environment: 'sandbox' })

    expect(state).toEqual({
      slug: 'acme',
      allowMultipleSubscriptions: false,
      prorationBehavior: 'invoice',
      benefitRevocationGracePeriod: 0,
      preventTrialAbuse: true,
      customerEmailsOff: [],
      portal: { updatePlan: true, pause: false },
      featureKindByKey: { priority_support: 'note' },
      productByKey: {},
      checkoutLinks: [],
    })
  })

  it('reads the provider\'s checkout links that sell a managed product, by catalog key', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'p_pro', visibility: 'public', benefits: [], prices: [], metadata: { managedBy: 'nuxt-backend', key: 'pro', interval: 'month' } },
      { id: 'p_pro_year', visibility: 'public', benefits: [], prices: [], metadata: { managedBy: 'nuxt-backend', key: 'pro', interval: 'year' } },
    ]) as never)
    vi.mocked(checkoutLinksList).mockResolvedValue(page([
      { id: 'cl_1', label: 'Launch tweet', metadata: {}, products: [{ id: 'p_pro' }, { id: 'p_pro_year' }, { id: 'p_unmanaged' }] },
      { id: 'cl_2', label: null, metadata: {}, products: [{ id: 'p_pro', isArchived: true }] },
      { id: 'cl_3', label: 'Consulting', metadata: {}, products: [{ id: 'p_unmanaged' }] },
    ]) as never)

    const state = await readBillingOrganizationState({ provider: 'polar', accessToken: 'tok', environment: 'sandbox' })

    // A link selling only archived or unmanaged products sells nothing of the catalog.
    expect(state?.checkoutLinks).toEqual([{ label: 'Launch tweet', keys: ['pro', 'pro:year'] }])
  })

  it('reads a yearly product made before plans had intervals by its own interval, as the sync finds it', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    vi.mocked(checkoutLinksList).mockResolvedValue(emptyPage as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'p_pro', visibility: 'public', recurringInterval: 'month', benefits: [], prices: [], metadata: { managedBy: 'nuxt-backend', key: 'pro' } },
      { id: 'p_pro_year', visibility: 'public', recurringInterval: 'year', benefits: [], prices: [], metadata: { managedBy: 'nuxt-backend', key: 'pro' } },
      // A tag says it all: a product tagged monthly stays the monthly one, whatever its interval.
      { id: 'p_team', visibility: 'public', recurringInterval: 'year', benefits: [], prices: [], metadata: { managedBy: 'nuxt-backend', key: 'team', interval: 'month' } },
    ]) as never)

    const state = await readBillingOrganizationState({ provider: 'polar', accessToken: 'tok', environment: 'sandbox' })

    expect(Object.keys(state?.productByKey ?? {}).sort()).toEqual(['pro', 'pro:year', 'team'])
  })

  it('leaves the checkout links out when the token may not read them, and reads the rest', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    vi.mocked(checkoutLinksList).mockResolvedValue({ ok: false, error: { statusCode: 403 } } as never)

    const state = await readBillingOrganizationState({ provider: 'polar', accessToken: 'tok', environment: 'sandbox' })

    expect(state).toMatchObject({ slug: 'acme' })
    expect(state).not.toHaveProperty('checkoutLinks')
  })

  it('reads which of the customer emails billing leans on the organization turned off', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([{ ...organizationPayload, customerEmailSettings: { orderConfirmation: true, subscriptionPastDue: false, subscriptionCancellation: false, subscriptionCycled: false, subscriptionRenewalReminder: false, subscriptionTrialConversionReminder: false, subscriptionUpdated: false } }]) as never)
    const state = await readBillingOrganizationState({ provider: 'polar', accessToken: 'tok', environment: 'sandbox' })
    // The renewal and its reminders count with the rest; a plan update's email being off is the organization's own business.
    expect(state?.customerEmailsOff).toEqual(['subscriptionRenewal', 'subscriptionPastDue', 'subscriptionCancellation', 'renewalReminder', 'trialReminder'])
  })

  it('reads each managed product\'s visibility, one live fixed price, benefit count and the package\'s credit benefits it still carries', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'p1', visibility: 'public', benefits: [{ id: 'b', type: 'meter_credit', properties: { units: 500 }, metadata: { managedBy: 'nuxt-backend', key: 'credits500-credits' } }], prices: [{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'usd' }, { amountType: 'fixed', priceAmount: 1, isArchived: true }], metadata: { managedBy: 'nuxt-backend', key: 'credits500' } },
      { id: 'p2', visibility: 'private', benefits: [], prices: [{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'usd' }, { amountType: 'fixed', priceAmount: 1800, priceCurrency: 'eur' }], metadata: { managedBy: 'nuxt-backend', key: 'credits500-gift' } },
    ]) as never)

    const state = await readBillingOrganizationState({ provider: 'polar', accessToken: 'tok', environment: 'sandbox' })

    // Every live fixed price, by its currency; an archived one never. The package's credit benefits still attached, for billing sync to detach.
    expect(state?.productByKey).toEqual({
      'credits500': { visibility: 'public', prices: { usd: 2000 }, benefits: 1, benefitKeys: ['credits500-credits'], creditBenefits: 1 },
      'credits500-gift': { visibility: 'private', prices: { usd: 2000, eur: 1800 }, benefits: 0, benefitKeys: [] },
    })
  })

  it('reads this app\'s own product where another app on the organization uses the same key', async () => {
    const pro = (id: string, amount: number) => ({ id, visibility: 'public', benefits: [], prices: [{ amountType: 'fixed', priceAmount: amount, priceCurrency: 'usd' }], metadata: { managedBy: 'nuxt-backend', key: 'pro' } })
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    vi.mocked(productsList).mockResolvedValue(page([pro('mine', 100), pro('theirs', 200)]) as never)
    const state = await readBillingOrganizationState({ provider: 'polar', accessToken: 'tok', environment: 'sandbox' }, undefined, { products: { pro: 'mine' }, meters: {} })
    expect(state?.productByKey.pro).toMatchObject({ prices: { usd: 100 } })
  })

  it('reads the product that is on sale where an archived one has the same key, in either order', async () => {
    const pack = (id: string, amount: number, isArchived: boolean) => ({ id, visibility: 'public', benefits: [], isArchived, prices: [{ amountType: 'fixed', priceAmount: amount, priceCurrency: 'usd' }], metadata: { managedBy: 'nuxt-backend', key: 'pack' } })
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    for (const items of [[pack('p1', 100, true), pack('p2', 200, false)], [pack('p2', 200, false), pack('p1', 100, true)]]) {
      vi.mocked(productsList).mockResolvedValue(page(items) as never)
      const live = (await readBillingOrganizationState({ provider: 'polar', accessToken: 'tok', environment: 'sandbox' }))?.productByKey.pack
      expect(live).toMatchObject({ prices: { usd: 200 } })
      expect(live).not.toHaveProperty('archived')
    }
    vi.mocked(productsList).mockResolvedValue(page([pack('p1', 100, true)]) as never)
    expect((await readBillingOrganizationState({ provider: 'polar', accessToken: 'tok', environment: 'sandbox' }))?.productByKey.pack).toMatchObject({ archived: true })
  })

  it('returns null when the token is refused (the live 401 path) instead of throwing', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue({ ok: false, error: new Error('401 Unauthorized') } as never)

    expect(await readBillingOrganizationState({ provider: 'polar', accessToken: 'expired', environment: 'sandbox' })).toBeNull()
  })

  it('returns null when a later page request throws', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    vi.mocked(benefitsList).mockRejectedValue(new Error('network down'))

    expect(await readBillingOrganizationState({ provider: 'polar', accessToken: 'tok', environment: 'sandbox' })).toBeNull()
  })
})

describe('collectBillingFindings', () => {
  it('warns about a meter nothing grants and nothing prices — no provider needed', () => {
    const findings = collectBillingFindings({
      meters: { credits: {}, tokens: {} },
      plans: { pro: { name: 'Pro', prices: { month: 2900 }, credits: { meter: 'credits', units: 500 } } },
    }, null, { tokenPresent: false })

    expect(statusOf(findings, 'billing-meter-usage')).toBe('warn')
    expect(findings.find(finding => finding.id === 'billing-meter-usage')?.message).toContain('tokens')
  })

  it('passes the meter check when a usage price is the only thing referencing it', () => {
    const findings = collectBillingFindings({
      meters: { tokens: {} },
      plans: { pro: { name: 'Pro', prices: { month: 2900 }, usage: [{ meter: 'tokens', unitAmount: 1 }] } },
    }, null, { tokenPresent: false })

    expect(statusOf(findings, 'billing-meter-usage')).toBe('pass')
  })

  it('skips every provider check when no token is visible — not a finding, not a crash', () => {
    const findings = collectBillingFindings(catalog, null, { tokenPresent: false })

    expect(findings.map(finding => finding.id)).toEqual(['billing-meter-usage'])
  })

  it('says the provider checks were skipped when the deployment holds a token this machine does not', () => {
    const dev = collectBillingFindings(catalog, null, { tokenPresent: false, deployedToken: { prod: false } })
    const skipped = dev.find(finding => finding.id === 'billing-organization')
    expect(skipped).toMatchObject({ status: 'warn', message: expect.stringContaining('The dev deployment holds BILLING_ACCESS_TOKEN, and the env doctor reads here does not') })
    expect(skipped!.fixHint).toContain('BILLING_ACCESS_TOKEN=<the deployment\'s token> npx nuxt-backend doctor --only billing')
    expect(dev.some(finding => finding.id === 'billing-proration')).toBe(false)
    const prod = collectBillingFindings(catalog, null, { tokenPresent: false, deployedToken: { prod: true } })
    expect(prod.find(finding => finding.id === 'billing-organization')!.fixHint).toContain('BACKEND_ENVIRONMENT=production npx nuxt-backend doctor --prod --only billing')
  })

  it('reports the refused token once and skips the checks behind it', () => {
    const findings = collectBillingFindings(catalog, null, { tokenPresent: true })

    expect(statusOf(findings, 'billing-organization')).toBe('warn')
    expect(findings.some(finding => finding.id === 'billing-proration')).toBe(false)
  })

  it('says nothing at all when the app declares no catalog', () => {
    expect(collectBillingFindings(null, healthyState, { tokenPresent: true })).toEqual([])
  })

  it('passes every cross-check for a healthy organization', () => {
    const findings = collectBillingFindings(catalog, healthyState, { tokenPresent: true })

    expect(findings.every(finding => finding.status === 'pass')).toBe(true)
    expect(findings.map(finding => finding.id)).toEqual([
      'billing-meter-usage',
      'billing-multiple-subscriptions',
      'billing-proration',
      'billing-feature-grace',
      'billing-trial-abuse',
      'billing-portal',
      'billing-customer-emails',
      'billing-checkout-links',
      'billing-currency',
      'billing-plan-features',
      'billing-catalog-drift',
      'billing-feature-flags',
    ])
  })

  it('warns about a product priced otherwise than the catalog says, in a currency both name', () => {
    const drift = (productByKey: BillingOrganizationState['productByKey']) => collectBillingFindings(catalog, { ...healthyState, productByKey: { ...healthyState.productByKey, ...productByKey } }, { tokenPresent: true })
      .find(entry => entry.id === 'billing-catalog-drift')
    expect(drift({})).toMatchObject({ status: 'pass' })
    expect(drift({
      credits500: { visibility: 'public', prices: { usd: 4000, eur: 1800 }, benefits: 0 },
    })).toMatchObject({ status: 'warn', message: expect.stringMatching(/^credits500 is priced 4000 usd, the catalog 2000 usd \(/) })
    // One the provider no longer sells: its checkouts fail, whatever it is priced.
    expect(drift({ credits500: { ...healthyState.productByKey.credits500, archived: true } })).toMatchObject({ status: 'warn', message: expect.stringMatching(/^credits500 is archived at the provider/), fixHint: expect.stringContaining('npx nuxt-backend billing sync') })
    // A product not made yet, or one with no price to read, is no drift.
    expect(drift({ pro: { visibility: 'public', prices: { usd: 2900 }, benefits: 0 } })).toMatchObject({ status: 'pass' })
    const { pro: _pro, ...withoutPro } = healthyState.productByKey
    expect(collectBillingFindings(catalog, { ...healthyState, productByKey: withoutPro }, { tokenPresent: true }).find(entry => entry.id === 'billing-catalog-drift')).toMatchObject({ status: 'pass' })
  })

  it('warns about a plan product that lacks a feature, and never of credits: the credit ledger grants them', () => {
    const yearly: Catalog = { ...catalog, plans: { pro: { ...catalog.plans!.pro!, prices: { month: 2900, year: 29000 }, credits: { meter: 'credits', units: { month: 500, year: 6000 } } } } }
    const lacking = collectBillingFindings(yearly, {
      ...healthyState,
      productByKey: { ...healthyState.productByKey, 'pro': { benefits: 0, benefitKeys: [] }, 'pro:year': { benefits: 1, benefitKeys: ['priority_support'] } },
    }, { tokenPresent: true }).find(entry => entry.id === 'billing-plan-features')
    expect(lacking).toMatchObject({ status: 'warn', message: 'product pro lacks priority_support: its subscribers do not see it in the provider\'s portal. The app grants it from your catalog all the same.' })
    // A catalog whose plans grant credits and no feature gets no finding: no product carries credits.
    const creditsOnly: Catalog = { meters: { credits: {} }, plans: { pro: { name: 'Pro', prices: { month: 2900 }, credits: { meter: 'credits', units: 500 } } } }
    expect(collectBillingFindings(creditsOnly, { ...healthyState, productByKey: { pro: { benefits: 0, benefitKeys: [] } } }, { tokenPresent: true }).some(entry => entry.id === 'billing-plan-features')).toBe(false)
    // Welcome credits are no benefit, and a catalog with no grant and no feature gets no finding.
    expect(collectBillingFindings({ meters: { credits: { property: 'amount' } }, plans: { free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 5, once: true } } } }, healthyState, { tokenPresent: true }).some(entry => entry.id === 'billing-plan-features')).toBe(false)
  })

  it('warns about a product that still carries a credit benefit the package made, which billing sync detaches', () => {
    const carrying = collectBillingFindings(catalog, {
      ...healthyState,
      productByKey: { ...healthyState.productByKey, pro: { benefits: 2, benefitKeys: ['pro-credits', 'priority_support'], creditBenefits: 1 }, credits500: { benefits: 1, benefitKeys: ['credits500-credits'], creditBenefits: 1 } },
    }, { tokenPresent: true }).find(entry => entry.id === 'billing-credit-features')
    expect(carrying).toMatchObject({ status: 'warn', message: expect.stringMatching(/^credits500, pro still carry a credit benefit the package made/), fixHint: expect.stringContaining('npx nuxt-backend billing sync') })
    // None left: no finding.
    expect(collectBillingFindings(catalog, healthyState, { tokenPresent: true }).some(entry => entry.id === 'billing-credit-features')).toBe(false)
  })

  it('warns about catalog products the provider sells through its own checkout links, and skips links it can\'t read', () => {
    const linked = collectBillingFindings(catalog, { ...healthyState, checkoutLinks: [{ label: 'Launch tweet', keys: ['pro'] }, { label: null, keys: ['credits500'] }] }, { tokenPresent: true })
    const found = linked.find(entry => entry.id === 'billing-checkout-links')
    expect(found).toMatchObject({ status: 'warn' })
    expect(found?.message).toContain('"Launch tweet" (pro); an unlabelled link (credits500)')

    const { checkoutLinks: _unread, ...unreadable } = healthyState
    expect(collectBillingFindings(catalog, unreadable, { tokenPresent: true }).some(entry => entry.id === 'billing-checkout-links')).toBe(false)
  })

  it('warns when several plans meet an organization that allows stacked subscriptions', () => {
    const twoPlans: Catalog = {
      plans: {
        pro: { name: 'Pro', prices: { month: 2900 } },
        ultra: { name: 'Ultra', prices: { month: 4900 } },
      },
    }

    expect(statusOf(collectBillingFindings(twoPlans, { ...healthyState, allowMultipleSubscriptions: true }, { tokenPresent: true }), 'billing-multiple-subscriptions')).toBe('warn')
    // One plan cannot be stacked with anything — the same setting is fine.
    expect(statusOf(collectBillingFindings(catalog, { ...healthyState, allowMultipleSubscriptions: true }, { tokenPresent: true }), 'billing-multiple-subscriptions')).toBe('pass')
  })

  it('warns when the customer portal starts a cheaper plan at once, and only while it changes plans', () => {
    const twoPlans: Catalog = {
      plans: {
        pro: { name: 'Pro', prices: { month: 2900 } },
        ultra: { name: 'Ultra', prices: { month: 4900 } },
      },
    }

    const settled = (prorationBehavior: string, declared = twoPlans, updatePlan = true) =>
      statusOf(collectBillingFindings(declared, { ...healthyState, prorationBehavior, portal: { updatePlan, pause: false } }, { tokenPresent: true }), 'billing-proration')
    expect(['invoice', 'prorate'].map(setting => settled(setting))).toEqual(['warn', 'warn'])
    // Both keep a cheaper plan for the period's end, as the app does.
    expect(['auto', 'next_period'].map(setting => settled(setting))).toEqual(['pass', 'pass'])
    // Nothing to switch to, or no switch in the portal: the app's own never read the setting.
    expect(settled('prorate', catalog)).toBe('pass')
    expect(settled('prorate', twoPlans, false)).toBe('pass')
  })

  it('warns when a benefit revocation grace period outlives the benefits the catalog grants', () => {
    expect(statusOf(collectBillingFindings(catalog, { ...healthyState, benefitRevocationGracePeriod: 7 }, { tokenPresent: true }), 'billing-feature-grace')).toBe('warn')
    // Nothing granted, nothing to keep granted.
    expect(statusOf(collectBillingFindings({ meters: {} }, { ...healthyState, benefitRevocationGracePeriod: 7 }, { tokenPresent: true }), 'billing-feature-grace')).toBe('pass')
  })

  it('warns when a plan offers a trial the organization does not protect', () => {
    const trialCatalog: Catalog = {
      plans: { pro: { name: 'Pro', prices: { month: 2900 }, trial: { interval: 'day', count: 14 } } },
    }

    expect(statusOf(collectBillingFindings(trialCatalog, { ...healthyState, preventTrialAbuse: false }, { tokenPresent: true }), 'billing-trial-abuse')).toBe('warn')
    expect(statusOf(collectBillingFindings(trialCatalog, healthyState, { tokenPresent: true }), 'billing-trial-abuse')).toBe('pass')
    // No trial declared: the setting cannot bite.
    expect(statusOf(collectBillingFindings(catalog, { ...healthyState, preventTrialAbuse: false }, { tokenPresent: true }), 'billing-trial-abuse')).toBe('pass')
  })

  it('warns when the provider\'s customer emails the inbox leans on are off, and names them', () => {
    const off = collectBillingFindings(catalog, { ...healthyState, customerEmailsOff: ['subscriptionPastDue', 'orderConfirmation'] }, { tokenPresent: true })
    expect(statusOf(off, 'billing-customer-emails')).toBe('warn')
    expect(off.find(entry => entry.id === 'billing-customer-emails')?.message).toContain('subscription past due, order confirmation')
    expect(statusOf(collectBillingFindings(catalog, healthyState, { tokenPresent: true }), 'billing-customer-emails')).toBe('pass')
    // Without a token there is nothing to read: no second warning.
    expect(collectBillingFindings(catalog, null, { tokenPresent: false }).map(entry => entry.id)).not.toContain('billing-customer-emails')
  })

  it('warns when the portal cannot change plan although the catalog sells several, and reports the pause toggle', () => {
    const twoPlans: Catalog = {
      plans: {
        pro: { name: 'Pro', prices: { month: 2900 } },
        ultra: { name: 'Ultra', prices: { month: 4900 } },
      },
    }
    const findings = collectBillingFindings(twoPlans, { ...healthyState, portal: { updatePlan: false, pause: true } }, { tokenPresent: true })

    expect(statusOf(findings, 'billing-portal')).toBe('warn')
    expect(findings.find(finding => finding.id === 'billing-portal')?.message).toContain('pause: on')
  })

  it('warns while a feature benefit is still the legacy custom type', () => {
    const findings = collectBillingFindings(catalog, { ...healthyState, featureKindByKey: { priority_support: 'note' } }, { tokenPresent: true })

    expect(statusOf(findings, 'billing-feature-flags')).toBe('warn')
    expect(findings.find(finding => finding.id === 'billing-feature-flags')?.message).toContain('priority_support')
    // Never synced yet is not legacy — there is nothing to recreate.
    expect(statusOf(collectBillingFindings(catalog, { ...healthyState, featureKindByKey: {} }, { tokenPresent: true }), 'billing-feature-flags')).toBe('pass')
  })
})

describe('BILLING_WEBHOOK_PROVISION_EVENTS', () => {
  it('is every event the billing pipeline reads, and nothing else', () => {
    expect([...BILLING_WEBHOOK_PROVISION_EVENTS].sort()).toEqual([...POLAR_READ_EVENTS].sort())
  })
})

describe('syncBillingCatalog — yearly prices, retired plans, drift', () => {
  const yearly: Catalog = {
    meters: { credits: {} },
    plans: {
      pro: { name: 'Pro', prices: { month: 2900, year: 29000 }, credits: { meter: 'credits', units: 500 }, trial: { interval: 'day', count: 14 } },
    },
  }
  /** A managed plan product at one interval, as the provider lists it. */
  const planProduct = (id: string, key: string, interval: 'month' | 'year', extra: Record<string, unknown> = {}) =>
    ({ id, name: 'Pro', recurringInterval: interval, prices: [{ amountType: 'fixed', priceAmount: interval === 'year' ? 29000 : 2900 }], metadata: { managedBy: 'nuxt-backend', key, interval }, ...extra })

  beforeEach(() => {
    vi.mocked(metersList).mockResolvedValue(page([{ id: 'mtr_1', metadata: { managedBy: 'nuxt-backend', key: 'credits' } }]) as never)
    let benefits = 0
    vi.mocked(benefitsCreate).mockImplementation((async () => ({ ok: true, value: { id: `ben_${++benefits}` } })) as never)
    let products = 0
    vi.mocked(productsCreate).mockImplementation((async () => ({ ok: true, value: { id: `prod_${++products}` } })) as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
    vi.mocked(productsUpdate).mockResolvedValue({ ok: true, value: {} } as never)
  })

  it('creates one product per priced interval, tagged with the plan and the interval, and no credit benefit on either', async () => {
    const result = await syncBillingCatalog(yearly, options)

    expect(productsCreate).toHaveBeenCalledWith(expect.objectContaining({
      recurringInterval: 'month',
      prices: [{ amountType: 'fixed', priceAmount: 2900, priceCurrency: 'usd' }],
      trialInterval: 'day',
      trialIntervalCount: 14,
      metadata: { managedBy: 'nuxt-backend', key: 'pro', interval: 'month' },
    }))
    expect(productsCreate).toHaveBeenCalledWith(expect.objectContaining({
      recurringInterval: 'year',
      prices: [{ amountType: 'fixed', priceAmount: 29000, priceCurrency: 'usd' }],
      trialInterval: 'day',
      metadata: { managedBy: 'nuxt-backend', key: 'pro', interval: 'year' },
    }))
    // The year's credits are the ledger's to grant.
    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(result.ids.products).toEqual({ 'pro': 'prod_1', 'pro:year': 'prod_2' })
    expect(result.ids.plans).toEqual({ pro: { month: 'prod_1', year: 'prod_2' } })
    expect(result.ids.retired).toBeUndefined()
  })

  it('archives a retired plan\'s products, keeps their ids, and creates nothing for it', async () => {
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month'), planProduct('prod_y', 'pro', 'year', { isArchived: true })]) as never)

    const result = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, retired: true } } }, options)

    expect(productsUpdate).toHaveBeenCalledTimes(1)
    expect(productsUpdate).toHaveBeenCalledWith({ id: 'prod_m', productUpdate: { isArchived: true } })
    expect(productsCreate).not.toHaveBeenCalled()
    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'archived', key: 'pro', id: 'prod_m' }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'exists', key: 'pro:year', note: 'retired (archived)' }))
    // A subscriber's plan still reads back by its key.
    expect(result.ids.plans).toEqual({ pro: { month: 'prod_m', year: 'prod_y' } })
    expect(result.ids.products).toEqual({ 'pro': 'prod_m', 'pro:year': 'prod_y' })
    expect(result.ids.retired).toEqual(['pro'])
  })

  it('puts an archived product the catalog sells back on sale, and only says so on a dry run', async () => {
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month', { isArchived: true }), planProduct('prod_y', 'pro', 'year'), { id: 'prod_pack', name: 'Pack', isArchived: true, prices: [{ amountType: 'fixed', priceAmount: 500 }], metadata: { managedBy: 'nuxt-backend', key: 'pack' } }]) as never)
    const { trial: _trial, ...untried } = yearly.plans!.pro!
    const sold: Catalog = { ...yearly, plans: { pro: untried }, packs: { pack: { name: 'Pack', price: 500, credits: { meter: 'credits', units: 100 } } } }

    const dry = await syncBillingCatalog(sold, { ...options, dryRun: true })
    expect(productsUpdate).not.toHaveBeenCalled()
    expect(dry.log.filter(entry => entry.action === 'would-update').map(entry => [entry.key, entry.id])).toEqual([['pro', 'prod_m'], ['pack', 'prod_pack']])

    const result = await syncBillingCatalog(sold, options)
    expect(vi.mocked(productsUpdate).mock.calls.map(([change]) => change)).toEqual(['prod_m', 'prod_pack'].map(id => ({ id, productUpdate: { isArchived: false } })))
    expect(productsCreate).not.toHaveBeenCalled()
    expect(result.log).toContainEqual({ action: 'updated', kind: 'product', key: 'pro', id: 'prod_m', note: 'archived at the provider, and the catalog sells it: put back on sale' })
    expect(result.ids.products).toEqual({ 'pro': 'prod_m', 'pro:year': 'prod_y', 'pack': 'prod_pack' })
  })

  it('sells the product that is on sale before an archived one under the same key, unless the archived one is this app\'s own', async () => {
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_old', 'pro', 'month', { isArchived: true }), planProduct('prod_m', 'pro', 'month'), planProduct('prod_y', 'pro', 'year')]) as never)

    expect((await syncBillingCatalog(yearly, options)).ids.products).toEqual({ 'pro': 'prod_m', 'pro:year': 'prod_y' })
    expect((await syncBillingCatalog(yearly, { ...options, previous: { products: { pro: 'prod_old' }, meters: {} } })).ids.products).toMatchObject({ pro: 'prod_old' })
  })

  it('archives a retired plan\'s product at an interval the catalog no longer prices, and reports no drift for it', async () => {
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month'), planProduct('prod_y', 'pro', 'year')]) as never)

    const result = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, prices: { month: 2900 }, retired: true } } }, options)

    expect(productsUpdate).toHaveBeenCalledWith({ id: 'prod_m', productUpdate: { isArchived: true } })
    expect(productsUpdate).toHaveBeenCalledWith({ id: 'prod_y', productUpdate: { isArchived: true } })
    expect(result.ids.plans).toEqual({ pro: { month: 'prod_m', year: 'prod_y' } })
    expect(result.log).not.toContainEqual(expect.objectContaining({ action: 'drift', key: 'pro:year' }))
    // Nothing to warn about at an interval it was never sold at.
    expect(result.log.filter(entry => entry.action === 'warn')).toEqual([])
  })

  it('keeps the id of an interval the catalog no longer prices for its subscribers, a sync later too', async () => {
    const monthly: Catalog = { ...yearly, plans: { pro: { ...yearly.plans!.pro!, prices: { month: 2900 } } } }
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month'), planProduct('prod_y', 'pro', 'year')]) as never)
    const first = await syncBillingCatalog(monthly, options)
    expect(first.ids.plans).toEqual({ pro: { month: 'prod_m' } })
    expect(first.ids.superseded).toEqual({ prod_y: 'pro:year' })
    // Archived in the dashboard since, and one an adopt replaced: both stay read as their plan.
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month')]) as never)
    const second = await syncBillingCatalog(monthly, { ...options, previous: first.ids, adopt: { pro: 'prod_mine' } })
    expect(second.ids.superseded).toEqual({ prod_y: 'pro:year', prod_m: 'pro' })
  })

  // The next run made a second product, and those who paid for the first lost their plan.
  it('keeps an adopted product and meter adopted on the next run, which names neither, whatever else carries the key', async () => {
    const catalog: Catalog = { ...yearly, plans: { pro: { ...yearly.plans!.pro!, prices: { month: 2900 } } } }
    const mine = { id: 'prod_mine', name: 'Pro', recurringInterval: 'month', prices: [], benefits: [], metadata: {} }
    vi.mocked(metersList).mockResolvedValue(page([{ id: 'mtr_mine', metadata: {} }]) as never)
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month'), mine]) as never)
    const first = await syncBillingCatalog(catalog, { ...options, adopt: { pro: 'prod_mine', credits: 'mtr_mine' } })
    expect(first.ids).toMatchObject({ plans: { pro: { month: 'prod_mine' } }, meters: { credits: { meterId: 'mtr_mine' } } })
    const next = await syncBillingCatalog(catalog, { ...options, dryRun: true, previous: first.ids })
    expect(next.ids).toMatchObject({ plans: { pro: { month: 'prod_mine' } }, meters: { credits: { meterId: 'mtr_mine' } } })
    expect(next.log).toContainEqual(expect.objectContaining({ action: 'adopted', kind: 'product', key: 'pro', id: 'prod_mine' }))
    expect(next.log).toContainEqual(expect.objectContaining({ action: 'adopted', kind: 'meter', key: 'credits', id: 'mtr_mine' }))
    // Gone from the provider, it can sell nothing: the one that carries the key does.
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month')]) as never)
    expect((await syncBillingCatalog(catalog, { ...options, dryRun: true, previous: first.ids })).ids.plans).toEqual({ pro: { month: 'prod_m' } })
  })

  it('records a retired plan\'s adopted product and leaves it as it is', async () => {
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month')]) as never)

    const result = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, retired: true } } }, { ...options, adopt: { 'pro:year': 'prod_legacy_year' } })

    expect(productsUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'prod_legacy_year' }))
    expect(result.ids.plans).toEqual({ pro: { month: 'prod_m', year: 'prod_legacy_year' } })
    expect(result.ids.retired).toEqual(['pro'])
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'adopted', key: 'pro:year', note: expect.stringContaining('archive it in the provider dashboard') }))
  })

  it('detaches the credit benefit a yearly product from before intervals carries, and finds the product by its key and interval', async () => {
    // A 0.1 yearly plan: tagged with its key alone, granting `pro-credits` once a year.
    const legacy = { id: 'ben_legacy', type: 'meter_credit', properties: { units: 6000, rollover: false, meterId: 'mtr_1' }, metadata: { managedBy: 'nuxt-backend', key: 'pro-credits' } }
    vi.mocked(benefitsList).mockResolvedValue(page([legacy]) as never)
    vi.mocked(productsList).mockResolvedValue(page([{ ...planProduct('prod_y', 'pro', 'year'), benefits: [legacy], metadata: { managedBy: 'nuxt-backend', key: 'pro' } }]) as never)

    const kept = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, prices: { year: 29000 }, credits: { meter: 'credits', units: { year: 6000 } } } } }, options)

    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(kept.ids.products).toEqual({ 'pro:year': 'prod_y' })
    expect(productsUpdateBenefits).toHaveBeenCalledWith({ id: 'prod_y', productBenefitsUpdate: { benefits: [] } })
    expect(kept.log).toContainEqual(expect.objectContaining({ action: 'detached', kind: 'feature', key: 'pro-credits', id: 'ben_legacy', note: 'from product pro: the credit ledger grants these credits' }))
  })

  it('only says it would archive on a dry run, and warns about a plan retired before its first sync', async () => {
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month')]) as never)

    const result = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, retired: true } } }, { ...options, dryRun: true })

    expect(productsUpdate).not.toHaveBeenCalled()
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'would-archive', key: 'pro' }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', key: 'pro:year', note: expect.stringContaining('nothing created') }))
  })

  it('pushes the catalog\'s trial to a product that offers another, and removes one the catalog dropped', async () => {
    vi.mocked(productsList).mockResolvedValue(page([
      planProduct('prod_m', 'pro', 'month', { trialInterval: 'day', trialIntervalCount: 7 }),
      planProduct('prod_y', 'pro', 'year', { trialInterval: 'day', trialIntervalCount: 14 }),
    ]) as never)

    const result = await syncBillingCatalog(yearly, options)

    // The yearly one already matches: one update, to the monthly.
    expect(productsUpdate).toHaveBeenCalledTimes(1)
    expect(productsUpdate).toHaveBeenCalledWith({ id: 'prod_m', productUpdate: { trialInterval: 'day', trialIntervalCount: 14 } })
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'updated', key: 'pro', note: 'trial 7 day, catalog says 14 day' }))

    vi.mocked(productsUpdate).mockClear()
    await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, trial: undefined } } }, options)
    expect(productsUpdate).toHaveBeenCalledWith({ id: 'prod_m', productUpdate: { trialInterval: null, trialIntervalCount: null } })
    expect(productsUpdate).toHaveBeenCalledWith({ id: 'prod_y', productUpdate: { trialInterval: null, trialIntervalCount: null } })
  })

  it('reports a priced interval the catalog dropped', async () => {
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month', { trialInterval: 'day', trialIntervalCount: 14 }), planProduct('prod_y', 'pro', 'year')]) as never)

    const result = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, prices: { month: 2900 } } } }, options)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'drift', kind: 'product', key: 'pro:year', id: 'prod_y' }))
    expect(productsUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'prod_y' }))
  })

  it('warns about a pack whose credits do not roll over', async () => {
    const result = await syncBillingCatalog({ meters: { credits: {} }, packs: { boost: { name: 'Boost', price: 500, credits: { meter: 'credits', units: 50, rollover: false } } } }, options)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', kind: 'product', key: 'boost', note: expect.stringContaining('rollover is off') }))
  })

  it('refuses a plan priced at no interval before the provider hears of anything', async () => {
    await expect(syncBillingCatalog({ plans: { pro: { name: 'Pro', prices: {} } } }, options)).rejects.toThrow('plans.pro has no price')
    await expect(syncBillingCatalog({ plans: { pro: { name: 'Pro' } } } as unknown as Catalog, options)).rejects.toThrow('plans.pro has no price')
    expect(metersList).not.toHaveBeenCalled()
  })
})

describe('the billing lifecycle in the catalog (LIFECYCLE)', () => {
  beforeEach(() => {
    let count = 0
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockImplementation((async () => ({ ok: true, value: { id: `ben_${++count}` } })) as never)
    vi.mocked(productsCreate).mockImplementation((async (args: { metadata: { key: string } }) => ({ ok: true, value: { id: `prod_${args.metadata.key}` } })) as never)
  })

  const created = (name: string) => vi.mocked(productsCreate).mock.calls.map(([args]) => args as unknown as Record<string, unknown>).find(args => args.name === name)

  it('sets a monthly meter cycle on the yearly product, and grants no credits there: the ledger grants a month at a time', async () => {
    await syncBillingCatalog({
      meters: { credits: {} },
      plans: { creator: { name: 'Creator', prices: { month: 1200, year: 12000 }, credits: { meter: 'credits', units: 500 }, meterCycle: 'month' } },
    }, options)
    const yearly = vi.mocked(productsCreate).mock.calls.map(([args]) => args as unknown as Record<string, unknown>).find(args => args.recurringInterval === 'year')!
    const monthly = vi.mocked(productsCreate).mock.calls.map(([args]) => args as unknown as Record<string, unknown>).find(args => args.recurringInterval === 'month')!
    expect(yearly).toMatchObject({ meterInterval: 'month', meterIntervalCount: 1 })
    expect(monthly).not.toHaveProperty('meterInterval')
    // No credit benefit on either product.
    expect(benefitsCreate).not.toHaveBeenCalled()
  })

  it('reports a yearly product made without the meter cycle, which the provider never changes', async () => {
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'prod_y', name: 'Creator', recurringInterval: 'year', meterInterval: null, metadata: { managedBy: 'nuxt-backend', key: 'creator', interval: 'year' }, prices: [], benefits: [] },
    ]) as never)
    const result = await syncBillingCatalog({ plans: { creator: { name: 'Creator', prices: { year: 12000 }, meterCycle: 'month' } } }, options)
    expect(result.log.find(entry => entry.id === 'prod_y')?.note).toContain('meter cycle none, catalog says month')
  })

  it('makes a reverse trial no product at all: no trial on the plan\'s products, no pass product, nothing in the map', async () => {
    const result = await syncBillingCatalog({
      plans: {
        free: { name: 'Free', prices: { month: 0 } },
        pro: { name: 'Pro', prices: { month: 1200 }, trial: { interval: 'day', count: 14, pass: true } },
      },
    }, options)
    expect(created('Pro')).not.toHaveProperty('trialInterval')
    expect(created('Pro (pass)')).toBeUndefined()
    expect(result.ids).not.toHaveProperty('passes')
  })

  it('refuses a reverse trial with no free plan to return to, and two of them', async () => {
    await expect(syncBillingCatalog({ plans: { pro: { name: 'Pro', prices: { month: 1200 }, trial: { pass: true } } } }, options))
      .rejects.toThrow('needs a free plan for the reverse trial to return to')
    await expect(syncBillingCatalog({
      plans: {
        free: { name: 'Free', prices: { month: 0 } },
        a: { name: 'A', prices: { month: 1200 }, trial: { pass: true } },
        b: { name: 'B', prices: { month: 2400 }, trial: { pass: true } },
      },
    }, options)).rejects.toThrow('a, b all run a reverse trial')
  })
})
