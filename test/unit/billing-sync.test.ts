import { beforeEach, describe, expect, it, vi } from 'vitest'
import { membersListMembers } from '@polar-sh/sdk/funcs/membersListMembers.js'
import { metersCreate } from '@polar-sh/sdk/funcs/metersCreate.js'
import { metersList } from '@polar-sh/sdk/funcs/metersList.js'
import { benefitsCreate } from '@polar-sh/sdk/funcs/benefitsCreate.js'
import { benefitsList } from '@polar-sh/sdk/funcs/benefitsList.js'
import { checkoutLinksList } from '@polar-sh/sdk/funcs/checkoutLinksList.js'
import { customFieldsCreate } from '@polar-sh/sdk/funcs/customFieldsCreate.js'
import { customFieldsList } from '@polar-sh/sdk/funcs/customFieldsList.js'
import { organizationsListOrganizations } from '@polar-sh/sdk/funcs/organizationsListOrganizations.js'
import { productsCreate } from '@polar-sh/sdk/funcs/productsCreate.js'
import { productsList } from '@polar-sh/sdk/funcs/productsList.js'
import { productsUpdate } from '@polar-sh/sdk/funcs/productsUpdate.js'
import { productsUpdateBenefits } from '@polar-sh/sdk/funcs/productsUpdateBenefits.js'
import { webhooksCreateWebhookEndpoint } from '@polar-sh/sdk/funcs/webhooksCreateWebhookEndpoint.js'
import { webhooksListWebhookEndpoints } from '@polar-sh/sdk/funcs/webhooksListWebhookEndpoints.js'
import { collectBillingFindings, readBillingOrganizationState, syncBillingCatalog, type BillingOrganizationState } from '../../src/cli/billing'
import { BILLING_WEBHOOK_PROVISION_EVENTS } from '../../src/convex/catalog'
import { REFRESH_EVENTS } from '../../src/convex/integrations/billing/events'
import type { BillingCatalog } from '../../src/convex/catalog'

vi.mock('@polar-sh/sdk/funcs/membersListMembers.js', () => ({ membersListMembers: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/metersCreate.js', () => ({ metersCreate: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/metersList.js', () => ({ metersList: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/benefitsCreate.js', () => ({ benefitsCreate: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/benefitsList.js', () => ({ benefitsList: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/checkoutLinksList.js', () => ({ checkoutLinksList: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/customFieldsCreate.js', () => ({ customFieldsCreate: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/customFieldsList.js', () => ({ customFieldsList: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/organizationsListOrganizations.js', () => ({ organizationsListOrganizations: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/productsCreate.js', () => ({ productsCreate: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/productsList.js', () => ({ productsList: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/productsUpdate.js', () => ({ productsUpdate: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/productsUpdateBenefits.js', () => ({ productsUpdateBenefits: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/webhooksCreateWebhookEndpoint.js', () => ({ webhooksCreateWebhookEndpoint: vi.fn() }))
vi.mock('@polar-sh/sdk/funcs/webhooksListWebhookEndpoints.js', () => ({ webhooksListWebhookEndpoints: vi.fn() }))

const emptyPage = { ok: true, value: { result: { items: [], pagination: { maxPage: 1 } } } }
const page = (items: unknown[]) => ({ ok: true, value: { result: { items, pagination: { maxPage: 1 } } } })

const catalog: BillingCatalog = {
  meters: { credits: {} },
  plans: {
    pro: { name: 'Pro', prices: { month: 2900 }, credits: { meter: 'credits', units: 500 }, features: ['priority_support'] },
  },
  packs: {
    credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 } },
  },
  features: { priority_support: { description: 'Priority support' } },
}

const options = { rootDir: '/tmp/x', environment: 'sandbox' as const, accessToken: 'tok', dryRun: false, adopt: {} }
const fakeClient = {} as never

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(organizationsListOrganizations).mockResolvedValue(page([{ defaultPresentmentCurrency: 'usd' }]) as never)
  vi.mocked(metersList).mockResolvedValue(emptyPage as never)
  vi.mocked(benefitsList).mockResolvedValue(emptyPage as never)
  vi.mocked(customFieldsList).mockResolvedValue(emptyPage as never)
  vi.mocked(productsList).mockResolvedValue(emptyPage as never)
  vi.mocked(checkoutLinksList).mockResolvedValue(emptyPage as never)
  vi.mocked(webhooksListWebhookEndpoints).mockResolvedValue(emptyPage as never)
})

describe('syncBillingCatalog', () => {
  it('creates meters, benefits, and products with managed tags and attaches benefits', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    let benefitCount = 0
    vi.mocked(benefitsCreate).mockImplementation((async () => ({ ok: true, value: { id: `ben_${++benefitCount}` } })) as never)
    let productCount = 0
    vi.mocked(productsCreate).mockImplementation((async () => ({ ok: true, value: { id: `prod_${++productCount}` } })) as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    const result = await syncBillingCatalog(catalog, options, fakeClient)

    // Sum meter by default, filtering on the event name (= catalog key).
    expect(metersCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      name: 'credits',
      aggregation: { func: 'sum', property: 'amount' },
      filter: { conjunction: 'and', clauses: [{ property: 'name', operator: 'eq', value: 'credits' }] },
      metadata: { managedBy: 'nuxt-backend', key: 'credits' },
    }))
    // Plan credits: per-cycle grant, no rollover by default; pack: rollover.
    expect(benefitsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      type: 'meter_credit',
      properties: { units: 500, rollover: false, meterId: 'mtr_1' },
      metadata: { managedBy: 'nuxt-backend', key: 'pro-credits' },
    }))
    expect(benefitsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      properties: { units: 500, rollover: true, meterId: 'mtr_1' },
      metadata: { managedBy: 'nuxt-backend', key: 'credits500-credits' },
    }))
    expect(productsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      name: 'Pro',
      recurringInterval: 'month',
      prices: [{ amountType: 'fixed', priceAmount: 2900, priceCurrency: 'usd' }],
    }))
    expect(productsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      name: '500 credits',
      recurringInterval: null,
    }))
    // The plan carries its credit benefit + the feature benefit.
    expect(productsUpdateBenefits).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      id: 'prod_1',
      productBenefitsUpdate: { benefits: expect.arrayContaining(['ben_2']) },
    }))
    expect(result.ids.meters.credits).toEqual({ meterId: 'mtr_1', eventName: 'credits', property: 'amount' })
    expect(Object.keys(result.ids.products)).toEqual(['pro', 'credits500'])
    // The packs, by key: what a gift may buy.
    expect(result.ids.packs).toEqual(['credits500'])
  })

  it('refuses a catalog key that is a pack\'s gift product key, before anything is created', async () => {
    const clashing = { ...catalog, features: { ...catalog.features, 'credits500-gift': { description: 'Clash' } } }
    await expect(syncBillingCatalog(clashing, options, fakeClient)).rejects.toThrow(/credits500-gift is the key of a pack's gift product/)
    expect(metersList).not.toHaveBeenCalled()
  })

  it('moves a gift twin to its pack\'s live price', async () => {
    vi.mocked(metersList).mockResolvedValue(page([{ id: 'mtr_1', metadata: { managedBy: 'nuxt-backend', key: 'credits' } }]) as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_new' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
    vi.mocked(productsUpdate).mockResolvedValue({ ok: true, value: {} } as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'prod_pack', name: '500 credits', prices: [{ amountType: 'fixed', priceAmount: 2500, priceCurrency: 'usd' }], metadata: { managedBy: 'nuxt-backend', key: 'credits500' } },
      { id: 'prod_twin', name: '500 credits (gift)', prices: [{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'usd' }], metadata: { managedBy: 'nuxt-backend', key: 'credits500-gift' } },
    ]) as never)

    const result = await syncBillingCatalog(catalog, options, fakeClient)

    expect(productsUpdate).toHaveBeenCalledWith(fakeClient, { id: 'prod_twin', productUpdate: { prices: [{ amountType: 'fixed', priceAmount: 2500, priceCurrency: 'usd' }] } })
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'updated', key: 'credits500-gift' }))
  })

  it('moves a gift twin to its pack\'s currency when only the currency differs', async () => {
    vi.mocked(metersList).mockResolvedValue(page([{ id: 'mtr_1', metadata: { managedBy: 'nuxt-backend', key: 'credits' } }]) as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_new' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
    vi.mocked(productsUpdate).mockResolvedValue({ ok: true, value: {} } as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'prod_pack', name: '500 credits', prices: [{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'usd' }], metadata: { managedBy: 'nuxt-backend', key: 'credits500' } },
      { id: 'prod_twin', name: '500 credits (gift)', prices: [{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'eur' }], metadata: { managedBy: 'nuxt-backend', key: 'credits500-gift' } },
    ]) as never)

    const result = await syncBillingCatalog(catalog, options, fakeClient)

    expect(productsUpdate).toHaveBeenCalledWith(fakeClient, { id: 'prod_twin', productUpdate: { prices: [{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'usd' }] } })
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'updated', key: 'credits500-gift', note: 'priced 2000 eur, the pack is 2000 usd' }))
  })

  it('detaches benefits attached to an existing gift twin, and only says so on a dry run', async () => {
    vi.mocked(metersList).mockResolvedValue(page([{ id: 'mtr_1', metadata: { managedBy: 'nuxt-backend', key: 'credits' } }]) as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_new' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
    const price = [{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'usd' }]
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'prod_pack', name: '500 credits', prices: price, metadata: { managedBy: 'nuxt-backend', key: 'credits500' } },
      { id: 'prod_twin', name: '500 credits (gift)', prices: price, benefits: [{ id: 'ben_credits' }], metadata: { managedBy: 'nuxt-backend', key: 'credits500-gift' } },
    ]) as never)

    const preview = await syncBillingCatalog(catalog, { ...options, dryRun: true }, fakeClient)
    expect(productsUpdateBenefits).not.toHaveBeenCalled()
    expect(preview.log).toContainEqual(expect.objectContaining({ action: 'would-update', key: 'credits500-gift', note: expect.stringContaining('1 benefit') }))

    const result = await syncBillingCatalog(catalog, options, fakeClient)
    // A twin grants nothing: the purchaser would otherwise receive credits too.
    expect(productsUpdateBenefits).toHaveBeenCalledWith(fakeClient, { id: 'prod_twin', productBenefitsUpdate: { benefits: [] } })
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'updated', key: 'credits500-gift' }))
  })

  it('creates a missing gift twin at its existing pack\'s live price, not the catalog\'s', async () => {
    vi.mocked(metersList).mockResolvedValue(page([{ id: 'mtr_1', metadata: { managedBy: 'nuxt-backend', key: 'credits' } }]) as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockImplementation((async (_client: unknown, payload: { metadata: { key: string } }) => ({ ok: true, value: { id: `prod_${payload.metadata.key}` } })) as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'prod_pack', name: '500 credits', prices: [{ amountType: 'fixed', priceAmount: 2500, priceCurrency: 'eur' }], metadata: { managedBy: 'nuxt-backend', key: 'credits500' } },
    ]) as never)

    await syncBillingCatalog(catalog, options, fakeClient)

    // The catalog still says 2000; the pack was priced again in the dashboard.
    expect(productsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      metadata: expect.objectContaining({ key: 'credits500-gift' }),
      prices: [{ amountType: 'fixed', priceAmount: 2500, priceCurrency: 'eur' }],
    }))
    expect(productsUpdate).not.toHaveBeenCalled()
  })

  it('creates each pack\'s private gift twin: its prices, no benefits, outside the products', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockImplementation((async (_client: unknown, payload: { metadata: { key: string } }) => ({ ok: true, value: { id: `prod_${payload.metadata.key}` } })) as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    const result = await syncBillingCatalog(catalog, options, fakeClient)

    expect(productsCreate).toHaveBeenCalledWith(fakeClient, {
      name: '500 credits (gift)',
      description: undefined,
      recurringInterval: null,
      prices: [{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'usd' }],
      visibility: 'private',
      metadata: { managedBy: 'nuxt-backend', key: 'credits500-gift', giftOf: 'credits500' },
    })
    // A twin grants nothing: the purchaser pays, the recipient's claim of the pack grants.
    expect(vi.mocked(productsUpdateBenefits).mock.calls.some(([, args]) => (args as { id: string }).id === 'prod_credits500-gift')).toBe(false)
    // Never sold on its own: not in the checkout allow-list, only in `gifts`.
    expect(result.ids.products).not.toHaveProperty('credits500-gift')
    expect(result.ids.gifts).toEqual({ credits500: 'prod_credits500-gift' })
  })

  it('a failed list request surfaces as an Error with the provider\'s detail', async () => {
    // The SDK returns its error as a value; a bare object thrown would print as
    // "[object Object]" with no stack.
    vi.mocked(metersList).mockResolvedValue({ ok: false, error: { status: 401, detail: 'invalid token' } } as never)
    const failure = await syncBillingCatalog(catalog, options, fakeClient).catch((cause: unknown) => cause)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('[nuxt-backend] billing sync: list request failed: {"status":401,"detail":"invalid token"}')
    expect((failure as Error).cause).toEqual({ status: 401, detail: 'invalid token' })
  })

  it.each([
    ['an Error, as-is', new Error('socket hang up'), 'socket hang up'],
    ['no error value, with the default message', undefined, '[nuxt-backend] billing sync: list request failed'],
    ['a string, as its detail', 'rate limited', '[nuxt-backend] billing sync: list request failed: rate limited'],
  ])('a failed list request surfaces %s', async (_label, error, message) => {
    vi.mocked(metersList).mockResolvedValue({ ok: false, error } as never)
    const failure = await syncBillingCatalog(catalog, options, fakeClient).catch((cause: unknown) => cause)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe(message)
  })

  it('is idempotent: a second run finds everything by tag and creates nothing', async () => {
    vi.mocked(metersList).mockResolvedValue(page([{ id: 'mtr_1', metadata: { managedBy: 'nuxt-backend', key: 'credits' } }]) as never)
    vi.mocked(benefitsList).mockResolvedValue(page([
      { id: 'ben_f', metadata: { managedBy: 'nuxt-backend', key: 'priority_support' } },
      { id: 'ben_p', metadata: { managedBy: 'nuxt-backend', key: 'pro-credits' } },
      { id: 'ben_c', metadata: { managedBy: 'nuxt-backend', key: 'credits500-credits' } },
    ]) as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'prod_pro', recurringInterval: 'month', benefits: [{ id: 'ben_p' }, { id: 'ben_f' }], metadata: { managedBy: 'nuxt-backend', key: 'pro', interval: 'month' } },
      { id: 'prod_pack', benefits: [{ id: 'ben_c' }], metadata: { managedBy: 'nuxt-backend', key: 'credits500' } },
      { id: 'prod_pack_gift', metadata: { managedBy: 'nuxt-backend', key: 'credits500-gift', giftOf: 'credits500' } },
    ]) as never)

    const result = await syncBillingCatalog(catalog, options, fakeClient)

    expect(metersCreate).not.toHaveBeenCalled()
    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(productsCreate).not.toHaveBeenCalled()
    expect(result.ids.products).toEqual({ pro: 'prod_pro', credits500: 'prod_pack' })
    expect(result.ids.plans).toEqual({ pro: { month: 'prod_pro' } })
    expect(result.ids.gifts).toEqual({ credits500: 'prod_pack_gift' })
    expect(result.log.every(entry => entry.action === 'exists')).toBe(true)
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

    const result = await syncBillingCatalog({ ...catalog, meters: { credits: { aggregation: 'count' } } }, options, fakeClient)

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

    const result = await syncBillingCatalog({ ...catalog, meters: { credits: { aggregation: 'count', unit: { one: 'page', other: 'pages' } } } }, options, fakeClient)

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

    const result = await syncBillingCatalog(catalog, options, fakeClient)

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

    const result = await syncBillingCatalog(catalog, options, fakeClient)

    expect(result.log.find(entry => entry.kind === 'product' && entry.key === 'pro')?.action).toBe('exists')
  })

  it('adopts existing products as-is: recorded, benefits untouched', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_new' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    const result = await syncBillingCatalog(catalog, { ...options, adopt: { pro: 'prod_existing' } }, fakeClient)

    expect(result.ids.products.pro).toBe('prod_existing')
    // Only the pack and its gift twin were created; the adopted plan got no benefit attachment.
    expect(productsCreate).toHaveBeenCalledTimes(2)
    expect(vi.mocked(productsUpdateBenefits).mock.calls.every(([, args]) => (args as { id: string }).id !== 'prod_existing')).toBe(true)
  })

  it('dry run plans without creating and skips id recording', async () => {
    const result = await syncBillingCatalog(catalog, { ...options, dryRun: true, webhookUrl: 'https://x.convex.site/billing/events' }, fakeClient)

    expect(metersCreate).not.toHaveBeenCalled()
    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(productsCreate).not.toHaveBeenCalled()
    expect(webhooksCreateWebhookEndpoint).not.toHaveBeenCalled()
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

    const result = await syncBillingCatalog(catalog, options, fakeClient)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'drift', key: 'legacy-plan' }))
  })

  it('provisions the webhook endpoint once and returns its secret', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_x' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
    vi.mocked(webhooksCreateWebhookEndpoint).mockResolvedValue({ ok: true, value: { id: 'wh_1', secret: 'whsec_new' } } as never)
    const url = 'https://x.convex.site/billing/events'

    const first = await syncBillingCatalog(catalog, { ...options, webhookUrl: url }, fakeClient)
    expect(webhooksCreateWebhookEndpoint).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      url,
      format: 'raw',
      events: [...BILLING_WEBHOOK_PROVISION_EVENTS],
    }))
    expect(first.webhook).toEqual({ id: 'wh_1', secret: 'whsec_new', created: true })

    // Found by URL the next time — with the secret the provider reports on
    // every read, so a secret the first run could not store is not lost.
    vi.mocked(webhooksListWebhookEndpoints).mockResolvedValue(page([{ id: 'wh_1', url, secret: 'whsec_new', enabled: true }]) as never)
    const second = await syncBillingCatalog(catalog, { ...options, webhookUrl: url }, fakeClient)
    expect(second.webhook).toEqual({ id: 'wh_1', secret: 'whsec_new', created: false })
    expect(second.log).toContainEqual({ action: 'exists', kind: 'webhook', key: url, id: 'wh_1' })
    expect(webhooksCreateWebhookEndpoint).toHaveBeenCalledTimes(1)
  })

  it('says when the endpoint it found is disabled, and holds no secret on a dry run', async () => {
    const url = 'https://x.convex.site/billing/events'
    vi.mocked(webhooksListWebhookEndpoints).mockResolvedValue(page([{ id: 'wh_1', url, secret: 'whsec_1', enabled: false }]) as never)

    const result = await syncBillingCatalog(catalog, { ...options, dryRun: true, webhookUrl: url }, fakeClient)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'exists', kind: 'webhook', note: expect.stringContaining('disabled') }))
    expect(result.webhook).toBeUndefined()
  })

  it('creates no endpoint when told not to, and logs why in its place', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_x' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)
    const url = 'https://x.convex.site/billing/events'

    const result = await syncBillingCatalog(catalog, { ...options, webhookUrl: url, webhookBlocked: 'not created: a secret is already there' }, fakeClient)

    expect(webhooksCreateWebhookEndpoint).not.toHaveBeenCalled()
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

    const result = await syncBillingCatalog(catalog, options, fakeClient)

    expect(productsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      name: 'Pro',
      prices: [{ amountType: 'fixed', priceAmount: 2900, priceCurrency: 'eur' }],
    }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'exists', kind: 'currency', key: 'eur' }))
  })

  it('pins the catalog currency, lowercased, and refuses one the organization does not default to', async () => {
    await expect(syncBillingCatalog({ ...catalog, currency: 'GBP' }, options, fakeClient)).rejects.toThrow('the organization\'s default currency is usd, and plans.pro, packs.credits500 have no price in it')
    expect(productsCreate).not.toHaveBeenCalled()

    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([{ defaultPresentmentCurrency: 'gbp' }]) as never)
    await syncBillingCatalog({ ...catalog, currency: 'GBP' }, options, fakeClient)
    expect(productsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      name: '500 credits',
      prices: [{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'gbp' }],
    }))
  })

  it('leaves the provider default and warns when the organization cannot be read', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue({ ok: false, error: new Error('403 Forbidden') } as never)

    const result = await syncBillingCatalog(catalog, options, fakeClient)

    expect(productsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      name: 'Pro',
      prices: [{ amountType: 'fixed', priceAmount: 2900 }],
    }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', kind: 'currency' }))
  })
})

describe('syncBillingCatalog — trials, usage prices, tax behaviour, custom fields', () => {
  const richCatalog: BillingCatalog = {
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
    await syncBillingCatalog(richCatalog, options, fakeClient)

    expect(customFieldsCreate).toHaveBeenCalledWith(fakeClient, {
      type: 'text',
      slug: 'company',
      name: 'Company',
      properties: {},
      metadata: { managedBy: 'nuxt-backend', key: 'company' },
    })
    expect(productsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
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
    await syncBillingCatalog(richCatalog, options, fakeClient)

    const pack = vi.mocked(productsCreate).mock.calls
      .map(([, args]) => args as { name: string, prices: unknown[], trialInterval?: string })
      .find(args => args.name === '500 credits')!
    expect(pack.prices).toEqual([{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'usd', taxBehavior: 'exclusive' }])
    expect(pack.trialInterval).toBeUndefined()
  })

  it('defaults the trial count to one interval and omits absent options entirely', async () => {
    await syncBillingCatalog({ plans: { basic: { name: 'Basic', prices: { month: 900 }, trial: { interval: 'month' } } } }, options, fakeClient)

    expect(productsCreate).toHaveBeenCalledWith(fakeClient, {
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
    }, options, fakeClient)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', kind: 'product', key: 'pro', note: expect.stringContaining('tokens') }))
    expect(productsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      prices: [{ amountType: 'fixed', priceAmount: 2900, priceCurrency: 'usd' }],
    }))
  })

  it('warns instead of attaching a custom field the catalog never declares', async () => {
    const result = await syncBillingCatalog({
      plans: { pro: { name: 'Pro', prices: { month: 2900 }, customFields: ['vat'] } },
    }, options, fakeClient)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', kind: 'product', key: 'pro', note: expect.stringContaining('vat') }))
    expect(vi.mocked(productsCreate).mock.calls[0]![1]).not.toHaveProperty('attachedCustomFields')
  })

  it('creates a select field with its options and finds an existing one by tag next run', async () => {
    const selectCatalog: BillingCatalog = {
      customFields: { plan_size: { type: 'select', options: [{ value: 's', label: 'Small' }] } },
    }
    await syncBillingCatalog(selectCatalog, options, fakeClient)
    expect(customFieldsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      type: 'select',
      slug: 'plan_size',
      name: 'plan_size',
      properties: { options: [{ value: 's', label: 'Small' }] },
    }))

    vi.mocked(customFieldsCreate).mockClear()
    vi.mocked(customFieldsList).mockResolvedValue(page([{ id: 'cf_9', metadata: { managedBy: 'nuxt-backend', key: 'plan_size' } }]) as never)
    const second = await syncBillingCatalog(selectCatalog, options, fakeClient)
    expect(customFieldsCreate).not.toHaveBeenCalled()
    expect(second.log).toContainEqual(expect.objectContaining({ action: 'exists', kind: 'custom-field', key: 'plan_size', id: 'cf_9' }))
  })

  it('adopts an existing custom field as-is and attaches it by its provider id', async () => {
    const result = await syncBillingCatalog(richCatalog, { ...options, adopt: { company: 'cf_existing' } }, fakeClient)

    expect(customFieldsCreate).not.toHaveBeenCalled()
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'adopted', kind: 'custom-field', key: 'company', id: 'cf_existing' }))
    expect(productsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      attachedCustomFields: [{ customFieldId: 'cf_existing', required: true }],
    }))
  })

  it('reports drift for a managed custom field whose key left the catalog', async () => {
    vi.mocked(customFieldsList).mockResolvedValue(page([{ id: 'cf_old', metadata: { managedBy: 'nuxt-backend', key: 'legacy' } }]) as never)

    const result = await syncBillingCatalog(richCatalog, options, fakeClient)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'drift', kind: 'custom-field', key: 'legacy', id: 'cf_old' }))
  })

  it('skips the custom-field list call entirely when the catalog declares none', async () => {
    await syncBillingCatalog(catalog, options, fakeClient)
    expect(customFieldsList).not.toHaveBeenCalled()
  })
})

describe('syncBillingCatalog — native feature-flag benefits', () => {
  it('creates feature benefits as the provider feature-flag type, keeping the gate key in metadata', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockResolvedValue({ ok: true, value: { id: 'ben_x' } } as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_x' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    await syncBillingCatalog(catalog, options, fakeClient)

    expect(benefitsCreate).toHaveBeenCalledWith(fakeClient, {
      type: 'feature_flag',
      description: 'Priority support',
      properties: {},
      metadata: { managedBy: 'nuxt-backend', key: 'priority_support' },
    })
  })

  it('falls back to the custom benefit — and says so — when the provider rejects the feature-flag type', async () => {
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockImplementation((async (_client: unknown, request: { type: string }) => (
      request.type === 'feature_flag'
        ? { ok: false, error: new Error('unknown benefit type') }
        : { ok: true, value: { id: 'ben_custom' } }
    )) as never)
    vi.mocked(productsCreate).mockResolvedValue({ ok: true, value: { id: 'prod_x' } } as never)
    vi.mocked(productsUpdateBenefits).mockResolvedValue({ ok: true, value: {} } as never)

    const result = await syncBillingCatalog({ features: { priority_support: { description: 'Priority support' } } }, options, fakeClient)

    expect(benefitsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({ type: 'custom', properties: { note: null } }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', kind: 'benefit', key: 'priority_support', note: expect.stringContaining('feature-flag') }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'created', kind: 'benefit', key: 'priority_support', id: 'ben_custom' }))
  })

  it('adopts an existing feature benefit untouched — no create of either type', async () => {
    vi.mocked(benefitsList).mockResolvedValue(page([
      { id: 'ben_legacy', type: 'custom', metadata: { managedBy: 'nuxt-backend', key: 'priority_support' } },
    ]) as never)

    const result = await syncBillingCatalog({ features: { priority_support: { description: 'Priority support' } } }, options, fakeClient)

    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'exists', kind: 'benefit', key: 'priority_support', id: 'ben_legacy' }))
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
  benefitTypeByKey: { priority_support: 'feature_flag' },
  memberModel: true,
  membersReadable: true,
  defaultCurrency: 'usd',
  productByKey: { 'pro': { visibility: 'public', prices: { usd: 2900 }, benefits: 2, benefitKeys: ['pro-credits', 'priority_support'] }, 'credits500': { visibility: 'public', prices: { usd: 2000 }, benefits: 1 }, 'credits500-gift': { visibility: 'private', prices: { usd: 2000 }, benefits: 0 } },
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
    vi.mocked(membersListMembers).mockResolvedValue(emptyPage as never)

    const state = await readBillingOrganizationState({ accessToken: 'tok', environment: 'sandbox' }, fakeClient)

    // The members read is the token-scope probe: one row at most, nothing written.
    expect(membersListMembers).toHaveBeenCalledWith(fakeClient, { limit: 1 })
    expect(state).toEqual({
      slug: 'acme',
      allowMultipleSubscriptions: false,
      prorationBehavior: 'invoice',
      benefitRevocationGracePeriod: 0,
      preventTrialAbuse: true,
      customerEmailsOff: [],
      portal: { updatePlan: true, pause: false },
      benefitTypeByKey: { priority_support: 'custom' },
      memberModel: true,
      membersReadable: true,
      productByKey: {},
      checkoutLinks: [],
    })
  })

  it('reads the provider\'s checkout links that sell a managed product, by catalog key', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    vi.mocked(membersListMembers).mockResolvedValue(emptyPage as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'p_pro', visibility: 'public', benefits: [], prices: [], metadata: { managedBy: 'nuxt-backend', key: 'pro', interval: 'month' } },
      { id: 'p_pro_year', visibility: 'public', benefits: [], prices: [], metadata: { managedBy: 'nuxt-backend', key: 'pro', interval: 'year' } },
    ]) as never)
    vi.mocked(checkoutLinksList).mockResolvedValue(page([
      { id: 'cl_1', label: 'Launch tweet', metadata: {}, products: [{ id: 'p_pro' }, { id: 'p_pro_year' }, { id: 'p_unmanaged' }] },
      { id: 'cl_2', label: null, metadata: {}, products: [{ id: 'p_pro', isArchived: true }] },
      { id: 'cl_3', label: 'Consulting', metadata: {}, products: [{ id: 'p_unmanaged' }] },
    ]) as never)

    const state = await readBillingOrganizationState({ accessToken: 'tok', environment: 'sandbox' }, fakeClient)

    // A link selling only archived or unmanaged products sells nothing of the catalog.
    expect(state?.checkoutLinks).toEqual([{ label: 'Launch tweet', keys: ['pro', 'pro:year'] }])
  })

  it('reads a yearly product made before plans had intervals by its own interval, as the sync finds it', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    vi.mocked(membersListMembers).mockResolvedValue(emptyPage as never)
    vi.mocked(checkoutLinksList).mockResolvedValue(emptyPage as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'p_pro', visibility: 'public', recurringInterval: 'month', benefits: [], prices: [], metadata: { managedBy: 'nuxt-backend', key: 'pro' } },
      { id: 'p_pro_year', visibility: 'public', recurringInterval: 'year', benefits: [], prices: [], metadata: { managedBy: 'nuxt-backend', key: 'pro' } },
      // A tag says it all: a product tagged monthly stays the monthly one, whatever its interval.
      { id: 'p_team', visibility: 'public', recurringInterval: 'year', benefits: [], prices: [], metadata: { managedBy: 'nuxt-backend', key: 'team', interval: 'month' } },
    ]) as never)

    const state = await readBillingOrganizationState({ accessToken: 'tok', environment: 'sandbox' }, fakeClient)

    expect(Object.keys(state?.productByKey ?? {}).sort()).toEqual(['pro', 'pro:year', 'team'])
  })

  it('leaves the checkout links out when the token may not read them, and reads the rest', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    vi.mocked(membersListMembers).mockResolvedValue(emptyPage as never)
    vi.mocked(checkoutLinksList).mockResolvedValue({ ok: false, error: { statusCode: 403 } } as never)

    const state = await readBillingOrganizationState({ accessToken: 'tok', environment: 'sandbox' }, fakeClient)

    expect(state).toMatchObject({ slug: 'acme', membersReadable: true })
    expect(state).not.toHaveProperty('checkoutLinks')
  })

  it('reads which of the customer emails billing leans on the organization turned off', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([{ ...organizationPayload, customerEmailSettings: { orderConfirmation: true, subscriptionPastDue: false, subscriptionCancellation: false, subscriptionCycled: false, subscriptionRenewalReminder: false, subscriptionTrialConversionReminder: false, subscriptionUpdated: false } }]) as never)
    vi.mocked(membersListMembers).mockResolvedValue(emptyPage as never)
    const state = await readBillingOrganizationState({ accessToken: 'tok', environment: 'sandbox' }, fakeClient)
    // The renewal and its reminders count with the rest; a plan update's email being off is the organization's own business.
    expect(state?.customerEmailsOff).toEqual(['subscriptionCycled', 'subscriptionPastDue', 'subscriptionCancellation', 'subscriptionRenewalReminder', 'subscriptionTrialConversionReminder'])
  })

  it('reads each managed product\'s visibility, one live fixed price and benefit count', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    vi.mocked(membersListMembers).mockResolvedValue(emptyPage as never)
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'p1', visibility: 'public', benefits: [{ id: 'b', type: 'meter_credit', properties: { units: 500 }, metadata: { managedBy: 'nuxt-backend', key: 'credits500-credits' } }], prices: [{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'usd' }, { amountType: 'fixed', priceAmount: 1, isArchived: true }], metadata: { managedBy: 'nuxt-backend', key: 'credits500' } },
      { id: 'p2', visibility: 'private', benefits: [], prices: [{ amountType: 'fixed', priceAmount: 2000, priceCurrency: 'usd' }, { amountType: 'fixed', priceAmount: 1800, priceCurrency: 'eur' }], metadata: { managedBy: 'nuxt-backend', key: 'credits500-gift' } },
    ]) as never)

    const state = await readBillingOrganizationState({ accessToken: 'tok', environment: 'sandbox' }, fakeClient)

    // Every live fixed price, by its currency; an archived one never. The managed credit grant's units, for the drift check.
    expect(state?.productByKey).toEqual({
      'credits500': { visibility: 'public', prices: { usd: 2000 }, benefits: 1, benefitKeys: ['credits500-credits'], creditUnits: 500 },
      'credits500-gift': { visibility: 'private', prices: { usd: 2000, eur: 1800 }, benefits: 0, benefitKeys: [] },
    })
  })

  it('reports a token the provider refuses the members read for', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([{ ...organizationPayload, featureSettings: null }]) as never)
    vi.mocked(membersListMembers).mockResolvedValue({ ok: false, error: { statusCode: 403 } } as never)

    expect(await readBillingOrganizationState({ accessToken: 'tok', environment: 'sandbox' }, fakeClient)).toMatchObject({ memberModel: false, membersReadable: false })
  })

  it('returns null when the token is refused (the live 401 path) instead of throwing', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue({ ok: false, error: new Error('401 Unauthorized') } as never)

    expect(await readBillingOrganizationState({ accessToken: 'expired', environment: 'sandbox' }, fakeClient)).toBeNull()
  })

  it('returns null when a later page request throws', async () => {
    vi.mocked(organizationsListOrganizations).mockResolvedValue(page([organizationPayload]) as never)
    vi.mocked(benefitsList).mockRejectedValue(new Error('network down'))

    expect(await readBillingOrganizationState({ accessToken: 'tok', environment: 'sandbox' }, fakeClient)).toBeNull()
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
      'billing-benefit-grace',
      'billing-trial-abuse',
      'billing-portal',
      'billing-customer-emails',
      'billing-team-customers',
      'billing-checkout-links',
      'billing-currency',
      'billing-plan-benefits',
      'billing-catalog-drift',
      'billing-gift-twins',
      'billing-feature-benefits',
    ])
  })

  it('warns about a product priced or granting otherwise than the catalog says, in a currency both name', () => {
    const drift = (productByKey: BillingOrganizationState['productByKey']) => collectBillingFindings(catalog, { ...healthyState, productByKey: { ...healthyState.productByKey, ...productByKey } }, { tokenPresent: true })
      .find(entry => entry.id === 'billing-catalog-drift')
    expect(drift({})).toMatchObject({ status: 'pass' })
    expect(drift({
      pro: { visibility: 'public', prices: { usd: 2900 }, benefits: 2, benefitKeys: ['pro-credits', 'priority_support'], creditUnits: 100 },
      credits500: { visibility: 'public', prices: { usd: 4000, eur: 1800 }, benefits: 1, creditUnits: 500 },
    })).toMatchObject({ status: 'warn', message: expect.stringMatching(/^pro grants 100 credits, the catalog 500; credits500 is priced 4000 usd, the catalog 2000 usd \(/) })
    // A product not made yet, or one whose grant can't be read, is no drift.
    expect(drift({ pro: { visibility: 'public', prices: { usd: 2900 }, benefits: 0 } })).toMatchObject({ status: 'pass' })
    const { pro: _pro, ...withoutPro } = healthyState.productByKey
    expect(collectBillingFindings(catalog, { ...healthyState, productByKey: withoutPro }, { tokenPresent: true }).find(entry => entry.id === 'billing-catalog-drift')).toMatchObject({ status: 'pass' })
  })

  it('warns about a plan product that lacks its credits or a feature, by the key each cycle grants under', () => {
    const yearly: BillingCatalog = { ...catalog, plans: { pro: { ...catalog.plans!.pro!, prices: { month: 2900, year: 29000 }, credits: { meter: 'credits', units: { month: 500, year: 6000 } } } } }
    const lacking = collectBillingFindings(yearly, {
      ...healthyState,
      productByKey: { ...healthyState.productByKey, 'pro': { benefits: 0, benefitKeys: [] }, 'pro:year': { benefits: 1, benefitKeys: ['priority_support'] } },
    }, { tokenPresent: true }).find(entry => entry.id === 'billing-plan-benefits')
    expect(lacking).toMatchObject({ status: 'warn', message: 'product pro lacks pro-credits, priority_support; product pro:year lacks pro-credits-year: their subscribers are granted none of it.' })
    // A yearly product made before plans had intervals grants `<plan>-credits`, which counts as its grant.
    const legacy = collectBillingFindings(yearly, {
      ...healthyState,
      productByKey: { ...healthyState.productByKey, 'pro:year': { benefits: 2, benefitKeys: ['pro-credits', 'priority_support'] } },
    }, { tokenPresent: true }).find(entry => entry.id === 'billing-plan-benefits')
    expect(legacy).toMatchObject({ status: 'pass' })
    // Welcome credits are no benefit, and a catalog with no grant and no feature gets no finding.
    expect(collectBillingFindings({ meters: { credits: { property: 'amount' } }, plans: { free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 5, once: true } } } }, healthyState, { tokenPresent: true }).some(entry => entry.id === 'billing-plan-benefits')).toBe(false)
  })

  it('warns about catalog products the provider sells through its own checkout links, and skips links it can\'t read', () => {
    const linked = collectBillingFindings(catalog, { ...healthyState, checkoutLinks: [{ label: 'Launch tweet', keys: ['pro'] }, { label: null, keys: ['credits500'] }] }, { tokenPresent: true })
    const found = linked.find(entry => entry.id === 'billing-checkout-links')
    expect(found).toMatchObject({ status: 'warn' })
    expect(found?.message).toContain('"Launch tweet" (pro); an unlabelled link (credits500)')

    const { checkoutLinks: _unread, ...unreadable } = healthyState
    expect(collectBillingFindings(catalog, unreadable, { tokenPresent: true }).some(entry => entry.id === 'billing-checkout-links')).toBe(false)
  })

  it.each([
    ['missing', {}, 'has no gift product'],
    ['public', { 'credits500-gift': { visibility: 'public', prices: { usd: 2000 } } }, 'is not private'],
    ['granting benefits', { 'credits500-gift': { visibility: 'private', prices: { usd: 2000 }, benefits: 1 } }, 'carries benefits'],
    ['at an old price', { 'credits500-gift': { visibility: 'private', prices: { usd: 1500 } } }, 'priced 1500 usd, the pack 2000 usd'],
    ['in another currency', { 'credits500-gift': { visibility: 'private', prices: { eur: 2000 } } }, 'priced 2000 eur, the pack 2000 usd'],
    ['missing a currency the pack has', { 'credits500': { visibility: 'public', prices: { usd: 2000, eur: 1800 } }, 'credits500-gift': { visibility: 'private', prices: { usd: 2000 } } }, 'priced 2000 usd, the pack 2000 usd, 1800 eur'],
    ['priced unreadably', { 'credits500-gift': { visibility: 'private' } }, 'can\'t be checked'],
    ['beside a pack priced unreadably', { 'credits500': { visibility: 'public' }, 'credits500-gift': { visibility: 'private', prices: { usd: 2000 } } }, 'can\'t be checked'],
  ])('warns about a pack whose gift product is %s', (_name, twins, message) => {
    const state = { ...healthyState, productByKey: { credits500: { visibility: 'public', prices: { usd: 2000 } }, ...twins } }
    const found = collectBillingFindings(catalog, state, { tokenPresent: true }).find(entry => entry.id === 'billing-gift-twins')
    expect(found).toMatchObject({ status: 'warn', message: expect.stringContaining(message) })
  })

  it('warns when the organization has no customer members, or the token can\'t read them', () => {
    const memberless = collectBillingFindings(catalog, { ...healthyState, memberModel: false }, { tokenPresent: true }).find(finding => finding.id === 'billing-team-customers')
    expect(memberless).toMatchObject({ status: 'warn', message: expect.stringContaining('team customer') })
    const scoped = collectBillingFindings(catalog, { ...healthyState, membersReadable: false }, { tokenPresent: true }).find(finding => finding.id === 'billing-team-customers')
    expect(scoped).toMatchObject({ status: 'warn', fixHint: expect.stringContaining('members:write and customer_sessions:write') })
  })

  it('warns when several plans meet an organization that allows stacked subscriptions', () => {
    const twoPlans: BillingCatalog = {
      plans: {
        pro: { name: 'Pro', prices: { month: 2900 } },
        ultra: { name: 'Ultra', prices: { month: 4900 } },
      },
    }

    expect(statusOf(collectBillingFindings(twoPlans, { ...healthyState, allowMultipleSubscriptions: true }, { tokenPresent: true }), 'billing-multiple-subscriptions')).toBe('warn')
    // One plan cannot be stacked with anything — the same setting is fine.
    expect(statusOf(collectBillingFindings(catalog, { ...healthyState, allowMultipleSubscriptions: true }, { tokenPresent: true }), 'billing-multiple-subscriptions')).toBe('pass')
  })

  it('warns when plan changes are deferred to the next period but the catalog sells upgrades', () => {
    const twoPlans: BillingCatalog = {
      plans: {
        pro: { name: 'Pro', prices: { month: 2900 } },
        ultra: { name: 'Ultra', prices: { month: 4900 } },
      },
    }

    expect(statusOf(collectBillingFindings(twoPlans, { ...healthyState, prorationBehavior: 'next_period' }, { tokenPresent: true }), 'billing-proration')).toBe('warn')
    expect(statusOf(collectBillingFindings(twoPlans, { ...healthyState, prorationBehavior: 'prorate' }, { tokenPresent: true }), 'billing-proration')).toBe('pass')
  })

  it('warns when a benefit revocation grace period outlives the benefits the catalog grants', () => {
    expect(statusOf(collectBillingFindings(catalog, { ...healthyState, benefitRevocationGracePeriod: 7 }, { tokenPresent: true }), 'billing-benefit-grace')).toBe('warn')
    // Nothing granted, nothing to keep granted.
    expect(statusOf(collectBillingFindings({ meters: {} }, { ...healthyState, benefitRevocationGracePeriod: 7 }, { tokenPresent: true }), 'billing-benefit-grace')).toBe('pass')
  })

  it('warns when a plan offers a trial the organization does not protect', () => {
    const trialCatalog: BillingCatalog = {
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
    const twoPlans: BillingCatalog = {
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
    const findings = collectBillingFindings(catalog, { ...healthyState, benefitTypeByKey: { priority_support: 'custom' } }, { tokenPresent: true })

    expect(statusOf(findings, 'billing-feature-benefits')).toBe('warn')
    expect(findings.find(finding => finding.id === 'billing-feature-benefits')?.message).toContain('priority_support')
    // Never synced yet is not legacy — there is nothing to recreate.
    expect(statusOf(collectBillingFindings(catalog, { ...healthyState, benefitTypeByKey: {} }, { tokenPresent: true }), 'billing-feature-benefits')).toBe('pass')
  })
})

describe('BILLING_WEBHOOK_PROVISION_EVENTS', () => {
  it('covers every event the runtime refresh set consumes', () => {
    for (const event of REFRESH_EVENTS) {
      expect(BILLING_WEBHOOK_PROVISION_EVENTS).toContain(event)
    }
  })
})

describe('syncBillingCatalog — yearly prices, retired plans, drift', () => {
  const yearly: BillingCatalog = {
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

  it('creates one product per priced interval, tagged with the plan and the interval, and a year\'s worth of credits on the yearly one', async () => {
    const result = await syncBillingCatalog(yearly, options, fakeClient)

    expect(productsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      recurringInterval: 'month',
      prices: [{ amountType: 'fixed', priceAmount: 2900, priceCurrency: 'usd' }],
      trialInterval: 'day',
      trialIntervalCount: 14,
      metadata: { managedBy: 'nuxt-backend', key: 'pro', interval: 'month' },
    }))
    expect(productsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      recurringInterval: 'year',
      prices: [{ amountType: 'fixed', priceAmount: 29000, priceCurrency: 'usd' }],
      trialInterval: 'day',
      metadata: { managedBy: 'nuxt-backend', key: 'pro', interval: 'year' },
    }))
    expect(benefitsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({
      properties: { units: 6000, rollover: false, meterId: 'mtr_1' },
      metadata: { managedBy: 'nuxt-backend', key: 'pro-credits-year' },
    }))
    expect(result.ids.products).toEqual({ 'pro': 'prod_1', 'pro:year': 'prod_2' })
    expect(result.ids.plans).toEqual({ pro: { month: 'prod_1', year: 'prod_2' } })
    expect(result.ids.retired).toBeUndefined()
  })

  it('grants each interval\'s own units when the catalog names them', async () => {
    await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, credits: { meter: 'credits', units: { month: 500, year: 5000 } } } } }, options, fakeClient)

    expect(benefitsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({ properties: expect.objectContaining({ units: 500 }), metadata: expect.objectContaining({ key: 'pro-credits' }) }))
    expect(benefitsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({ properties: expect.objectContaining({ units: 5000 }), metadata: expect.objectContaining({ key: 'pro-credits-year' }) }))
  })

  it('archives a retired plan\'s products, keeps their ids, and creates nothing for it', async () => {
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month'), planProduct('prod_y', 'pro', 'year', { isArchived: true })]) as never)

    const result = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, retired: true } } }, options, fakeClient)

    expect(productsUpdate).toHaveBeenCalledTimes(1)
    expect(productsUpdate).toHaveBeenCalledWith(fakeClient, { id: 'prod_m', productUpdate: { isArchived: true } })
    expect(productsCreate).not.toHaveBeenCalled()
    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'archived', key: 'pro', id: 'prod_m' }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'exists', key: 'pro:year', note: 'retired (archived)' }))
    // A subscriber's plan still reads back by its key.
    expect(result.ids.plans).toEqual({ pro: { month: 'prod_m', year: 'prod_y' } })
    expect(result.ids.products).toEqual({ 'pro': 'prod_m', 'pro:year': 'prod_y' })
    expect(result.ids.retired).toEqual(['pro'])
  })

  it('archives a retired plan\'s product at an interval the catalog no longer prices, and reports no drift for it', async () => {
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month'), planProduct('prod_y', 'pro', 'year')]) as never)

    const result = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, prices: { month: 2900 }, retired: true } } }, options, fakeClient)

    expect(productsUpdate).toHaveBeenCalledWith(fakeClient, { id: 'prod_m', productUpdate: { isArchived: true } })
    expect(productsUpdate).toHaveBeenCalledWith(fakeClient, { id: 'prod_y', productUpdate: { isArchived: true } })
    expect(result.ids.plans).toEqual({ pro: { month: 'prod_m', year: 'prod_y' } })
    expect(result.log).not.toContainEqual(expect.objectContaining({ action: 'drift', key: 'pro:year' }))
    // Nothing to warn about at an interval it was never sold at.
    expect(result.log.filter(entry => entry.action === 'warn')).toEqual([])
  })

  it('records a retired plan\'s adopted product and leaves it as it is', async () => {
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month')]) as never)

    const result = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, retired: true } } }, { ...options, adopt: { 'pro:year': 'prod_legacy_year' } }, fakeClient)

    expect(productsUpdate).not.toHaveBeenCalledWith(fakeClient, expect.objectContaining({ id: 'prod_legacy_year' }))
    expect(result.ids.plans).toEqual({ pro: { month: 'prod_m', year: 'prod_legacy_year' } })
    expect(result.ids.retired).toEqual(['pro'])
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'adopted', key: 'pro:year', note: expect.stringContaining('archive it in the provider dashboard') }))
  })

  it('keeps the credit benefit a yearly product from before intervals carries, and gives a new monthly price its own', async () => {
    // A 0.1 yearly plan: tagged with its key alone, granting `pro-credits` once a year.
    vi.mocked(benefitsList).mockResolvedValue(page([
      { id: 'ben_legacy', type: 'meter_credit', properties: { units: 6000, rollover: false, meterId: 'mtr_1' }, metadata: { managedBy: 'nuxt-backend', key: 'pro-credits' } },
    ]) as never)
    vi.mocked(productsList).mockResolvedValue(page([{ ...planProduct('prod_y', 'pro', 'year'), metadata: { managedBy: 'nuxt-backend', key: 'pro' } }]) as never)

    const kept = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, prices: { year: 29000 }, credits: { meter: 'credits', units: { year: 6000 } } } } }, options, fakeClient)

    // Found by its key and interval, checked against the year's grant: no second benefit, no drift.
    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(kept.ids.products).toEqual({ 'pro:year': 'prod_y' })
    expect(kept.log).toContainEqual(expect.objectContaining({ action: 'exists', kind: 'benefit', key: 'pro-credits' }))
    expect(kept.log.filter(entry => entry.action === 'drift')).toEqual([])

    // The same `units` as a number now means a month's: twelve times that is drift, still no new benefit.
    const drifted = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, prices: { year: 29000 }, credits: { meter: 'credits', units: 6000 } } } }, options, fakeClient)
    expect(benefitsCreate).not.toHaveBeenCalled()
    expect(drifted.log).toContainEqual(expect.objectContaining({ action: 'drift', kind: 'benefit', key: 'pro-credits', note: expect.stringContaining('grants 6000 units, catalog says 72000') }))

    // A monthly price added beside it grants a benefit of its own.
    await syncBillingCatalog(yearly, options, fakeClient)
    expect(benefitsCreate).toHaveBeenCalledTimes(1)
    expect(benefitsCreate).toHaveBeenCalledWith(fakeClient, expect.objectContaining({ properties: expect.objectContaining({ units: 500 }), metadata: expect.objectContaining({ key: 'pro-credits-month' }) }))
  })

  it('only says it would archive on a dry run, and warns about a plan retired before its first sync', async () => {
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month')]) as never)

    const result = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, retired: true } } }, { ...options, dryRun: true }, fakeClient)

    expect(productsUpdate).not.toHaveBeenCalled()
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'would-archive', key: 'pro' }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', key: 'pro:year', note: expect.stringContaining('nothing created') }))
  })

  it('pushes the catalog\'s trial to a product that offers another, and removes one the catalog dropped', async () => {
    vi.mocked(productsList).mockResolvedValue(page([
      planProduct('prod_m', 'pro', 'month', { trialInterval: 'day', trialIntervalCount: 7 }),
      planProduct('prod_y', 'pro', 'year', { trialInterval: 'day', trialIntervalCount: 14 }),
    ]) as never)

    const result = await syncBillingCatalog(yearly, options, fakeClient)

    // The yearly one already matches: one update, to the monthly.
    expect(productsUpdate).toHaveBeenCalledTimes(1)
    expect(productsUpdate).toHaveBeenCalledWith(fakeClient, { id: 'prod_m', productUpdate: { trialInterval: 'day', trialIntervalCount: 14 } })
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'updated', key: 'pro', note: 'trial 7 day, catalog says 14 day' }))

    vi.mocked(productsUpdate).mockClear()
    await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, trial: undefined } } }, options, fakeClient)
    expect(productsUpdate).toHaveBeenCalledWith(fakeClient, { id: 'prod_m', productUpdate: { trialInterval: null, trialIntervalCount: null } })
    expect(productsUpdate).toHaveBeenCalledWith(fakeClient, { id: 'prod_y', productUpdate: { trialInterval: null, trialIntervalCount: null } })
  })

  it('reports a credit grant whose units or rollover moved, and a priced interval the catalog dropped', async () => {
    vi.mocked(benefitsList).mockResolvedValue(page([
      { id: 'ben_m', type: 'meter_credit', properties: { units: 400, rollover: true, meterId: 'mtr_1' }, metadata: { managedBy: 'nuxt-backend', key: 'pro-credits' } },
    ]) as never)
    vi.mocked(productsList).mockResolvedValue(page([planProduct('prod_m', 'pro', 'month', { trialInterval: 'day', trialIntervalCount: 14 }), planProduct('prod_y', 'pro', 'year')]) as never)

    const result = await syncBillingCatalog({ ...yearly, plans: { pro: { ...yearly.plans!.pro!, prices: { month: 2900 } } } }, options, fakeClient)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'drift', kind: 'benefit', key: 'pro-credits', note: expect.stringContaining('grants 400 units, catalog says 500; rollover on, catalog says off') }))
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'drift', kind: 'product', key: 'pro:year', id: 'prod_y' }))
    expect(productsUpdate).not.toHaveBeenCalledWith(fakeClient, expect.objectContaining({ id: 'prod_y' }))
  })

  it('warns about a pack whose credits do not roll over', async () => {
    const result = await syncBillingCatalog({ meters: { credits: {} }, packs: { boost: { name: 'Boost', price: 500, credits: { meter: 'credits', units: 50, rollover: false } } } }, options, fakeClient)

    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', kind: 'product', key: 'boost', note: expect.stringContaining('rollover is off') }))
  })

  it('refuses a plan still written as 0.1 wrote it, or priced at no interval, before the provider hears of anything', async () => {
    const legacy = { plans: { pro: { name: 'Pro', interval: 'year', price: 29000 } } } as unknown as BillingCatalog
    await expect(syncBillingCatalog(legacy, options, fakeClient)).rejects.toThrow('write `prices: { year: 29000 }`')
    // A yearly plan's credits were a year's grant: the line keeps them one.
    const credited = { plans: { pro: { name: 'Pro', interval: 'year', price: 29000, credits: { meter: 'credits', units: 6000 } } } } as unknown as BillingCatalog
    await expect(syncBillingCatalog(credited, options, fakeClient)).rejects.toThrow('`credits: { …, units: { year: 6000 } }`')
    await expect(syncBillingCatalog({ plans: { pro: { name: 'Pro', prices: {} } } }, options, fakeClient)).rejects.toThrow('plans.pro has no price')
    expect(metersList).not.toHaveBeenCalled()
  })
})

describe('the billing lifecycle in the catalog (LIFECYCLE)', () => {
  beforeEach(() => {
    let count = 0
    vi.mocked(metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(benefitsCreate).mockImplementation((async () => ({ ok: true, value: { id: `ben_${++count}` } })) as never)
    vi.mocked(productsCreate).mockImplementation((async (_client: unknown, args: { metadata: { key: string } }) => ({ ok: true, value: { id: `prod_${args.metadata.key}` } })) as never)
  })

  const created = (name: string) => vi.mocked(productsCreate).mock.calls.map(([, args]) => args as Record<string, unknown>).find(args => args.name === name)

  it('sets a monthly meter cycle on the yearly product, which grants a month\'s credits', async () => {
    await syncBillingCatalog({
      meters: { credits: {} },
      plans: { creator: { name: 'Creator', prices: { month: 1200, year: 12000 }, credits: { meter: 'credits', units: 500 }, meterCycle: 'month' } },
    }, options, fakeClient)
    const yearly = vi.mocked(productsCreate).mock.calls.map(([, args]) => args as Record<string, unknown>).find(args => args.recurringInterval === 'year')!
    const monthly = vi.mocked(productsCreate).mock.calls.map(([, args]) => args as Record<string, unknown>).find(args => args.recurringInterval === 'month')!
    expect(yearly).toMatchObject({ meterInterval: 'month', meterIntervalCount: 1 })
    expect(monthly).not.toHaveProperty('meterInterval')
    // One benefit of 500 a month, on both products: no year's grant of 6000.
    const grants = vi.mocked(benefitsCreate).mock.calls.map(([, args]) => (args as { properties?: { units?: number } }).properties?.units).filter(Boolean)
    expect(grants).toEqual([500])
  })

  it('reports a yearly product made without the meter cycle, which the provider never changes', async () => {
    vi.mocked(productsList).mockResolvedValue(page([
      { id: 'prod_y', name: 'Creator', recurringInterval: 'year', meterInterval: null, metadata: { managedBy: 'nuxt-backend', key: 'creator', interval: 'year' }, prices: [], benefits: [] },
    ]) as never)
    const result = await syncBillingCatalog({ plans: { creator: { name: 'Creator', prices: { year: 12000 }, meterCycle: 'month' } } }, options, fakeClient)
    expect(result.log.find(entry => entry.id === 'prod_y')?.note).toContain('meter cycle none, catalog says month')
  })

  it('makes a reverse trial a pass: no trial on the plan\'s products, a pass product and its length in the map', async () => {
    const result = await syncBillingCatalog({
      plans: {
        free: { name: 'Free', prices: { month: 0 } },
        pro: { name: 'Pro', prices: { month: 1200 }, trial: { interval: 'day', count: 14, pass: true } },
      },
    }, options, fakeClient)
    expect(created('Pro')).not.toHaveProperty('trialInterval')
    expect(created('Pro (pass)')).toMatchObject({ visibility: 'private', recurringInterval: 'month' })
    expect(result.ids.passes?.pro).toEqual({ pass: 'prod_pro-pass', months: {}, trialDays: 14 })
  })

  it('refuses a reverse trial with no free plan to return to, and two of them', async () => {
    await expect(syncBillingCatalog({ plans: { pro: { name: 'Pro', prices: { month: 1200 }, trial: { pass: true } } } }, options, fakeClient))
      .rejects.toThrow('needs a free plan for the reverse trial to return to')
    await expect(syncBillingCatalog({
      plans: {
        free: { name: 'Free', prices: { month: 0 } },
        a: { name: 'A', prices: { month: 1200 }, trial: { pass: true } },
        b: { name: 'B', prices: { month: 2400 }, trial: { pass: true } },
      },
    }, options, fakeClient)).rejects.toThrow('a, b all run a reverse trial')
  })
})
