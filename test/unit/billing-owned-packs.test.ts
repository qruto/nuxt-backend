import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Catalog, type CatalogPack, coversPlan, isOwnedPack } from '#hub/catalog'
import { adapterProducts, syncAdapterCatalog } from '../../src/cli/billing/adapter-sync'
import { adapterProductKeys } from '../../src/cli/billing/adapter-doctor'
import { refuseInvalidPacks } from '../../src/cli/billing/plans'
import { syncBillingCatalog } from '../../src/cli/billing'
import { currentGrants, ownedProductId } from '../../src/convex/billing/grants'
import { coveredBy, createOwnedPacks, ownedPacks, ownsPack } from '../../src/convex/billing/owned'
import type { BillingProvider, ProviderProduct } from '../../src/convex/billing/providers/provider'
import { polarWire } from '../fixtures/polar-wire'

// A pack that sells a feature or a plan for good, off the catalog in code:
// what one plan covers of another, what an owner is not sold again, and what
// `billing sync` makes, archives and refuses for it. What happens when one is
// bought, refunded or given is test/convex-component/commerce-suite.ts.

const CATALOG = {
  currency: 'usd',
  meters: { credits: {} },
  features: { reports: { description: 'Reports' }, export_4k: { description: 'Export in 4K' }, sso: { description: 'Single sign-on' } },
  quotas: { projects: { description: 'Projects' } },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 10 }, quotas: { projects: 1 } },
    basic: { name: 'Basic', prices: { month: 500 }, credits: { meter: 'credits', units: 100 }, quotas: { projects: 3 } },
    pro: { name: 'Pro', prices: { month: 1500 }, features: ['reports'], credits: { meter: 'credits', units: 500 }, quotas: { projects: 20 } },
    team: { name: 'Team', prices: { month: 4900 }, features: ['reports', 'sso'], credits: { meter: 'credits', units: 400 }, quotas: { projects: 'unlimited' } },
  },
  packs: {
    credits100: { name: '100 credits', price: 500, credits: { meter: 'credits', units: 100 } },
    export4k: { name: 'Export in 4K', price: 900, features: ['export_4k'] },
    reports: { name: 'Reports for good', price: 1900, features: ['reports'] },
    starter: { name: 'Export and credits', price: 1200, features: ['export_4k'], credits: { meter: 'credits', units: 50 } },
    lifetime: { name: 'Lifetime access', price: 24900, plan: 'pro' },
  },
} satisfies Catalog

const row = (pack: string, at = 1) => ({ id: `row_${pack}`, pack, at })

describe('what is owned for good', () => {
  it('is a pack that gives a feature or a plan, never one of credits alone', () => {
    expect(Object.entries(CATALOG.packs).filter(([, pack]) => isOwnedPack(pack as CatalogPack)).map(([key]) => key)).toEqual(['export4k', 'reports', 'starter', 'lifetime'])
    expect(isOwnedPack({ features: [] })).toBe(false)
  })

  it('covers a plan with nothing more in it: no other feature, no higher limit, no more credits', () => {
    const covers = (held: string, plan: string, catalog: Catalog = CATALOG) => coversPlan(catalog, held, plan)
    expect(covers('pro', 'pro')).toBe(true)
    expect(covers('pro', 'basic')).toBe(true)
    // Another feature, and a higher limit.
    expect(covers('pro', 'team')).toBe(false)
    // Every feature and limit, and fewer credits.
    expect(covers('team', 'pro')).toBe(false)
    expect(covers('team', 'basic')).toBe(true)
    // The same features and credits with a higher limit, or a limit the plan held has not.
    const limits: Catalog = { ...CATALOG, plans: { pro: CATALOG.plans.pro, wide: { ...CATALOG.plans.pro, quotas: { projects: 'unlimited' } }, seats: { ...CATALOG.plans.pro, quotas: { seats: 1 } } } }
    expect(covers('pro', 'wide', limits)).toBe(false)
    expect(covers('pro', 'seats', limits)).toBe(false)
    expect(covers('wide', 'pro', limits)).toBe(true)
    // Credits on another meter are others, and credits granted once are not a month's.
    const meters: Catalog = { ...CATALOG, plans: { ...CATALOG.plans, basic: { ...CATALOG.plans.basic, credits: { meter: 'images', units: 1 } }, trial: { name: 'Trial', prices: { month: 100 }, credits: { meter: 'credits', units: 9000, once: true } } } }
    expect(covers('pro', 'basic', meters)).toBe(false)
    expect(covers('pro', 'trial', meters)).toBe(true)
    expect(covers('trial', 'pro', meters)).toBe(false)
    // A plan the catalog no longer has covers itself alone.
    expect(covers('gone', 'gone')).toBe(true)
    expect(covers('gone', 'basic')).toBe(false)
  })

  it('lists each pack once, by its name and its first day, one the catalog lost by its key', () => {
    expect(ownedPacks([row('lifetime', 5), row('lifetime', 9), row('gone', 7)], CATALOG)).toEqual([
      { pack: 'lifetime', name: 'Lifetime access', plan: 'pro', since: 5 },
      { pack: 'gone', name: 'gone', since: 7 },
    ])
  })

  it('sells an owner nothing that adds nothing: the same pack, a feature their plan for good has, a lesser plan', () => {
    expect(coveredBy([], CATALOG)).toEqual({ plans: [], packs: [] })
    expect(coveredBy([row('lifetime')], CATALOG)).toEqual({ plans: ['basic', 'pro'], packs: ['reports', 'lifetime'] })
    expect(coveredBy([row('export4k')], CATALOG)).toEqual({ plans: [], packs: ['export4k'] })
    // The same feature with credits beside it still sells those, until that very pack is owned.
    expect(ownsPack(CATALOG, [row('export4k')], 'starter')).toBe(false)
    expect(ownsPack(CATALOG, [row('starter')], 'starter')).toBe(true)
    expect(ownsPack(CATALOG, [row('starter')], 'export4k')).toBe(true)
    expect(ownsPack(CATALOG, [row('credits100')], 'credits100')).toBe(false)
  })

  it('counts with the plan at every gate, and stays when the plan goes', () => {
    const benefit = (key: string) => ({ benefitId: `local:feature:${key}`, metadata: { key } })
    const sold = new Map([['prod_team', [benefit('sso')]], [ownedProductId('export4k'), [benefit('export_4k')]]])
    const keys = (held: Parameters<typeof currentGrants>[0]) => currentGrants(held, sold).map(({ metadata }) => metadata?.key)
    expect(keys({ activeProductIds: ['prod_team'], owned: ['export4k'], benefits: [] })).toEqual(['sso', 'export_4k'])
    expect(keys({ activeProductIds: [], owned: ['export4k'], benefits: [] })).toEqual(['export_4k'])
    expect(keys({ activeProductIds: [], benefits: [] })).toEqual([])
  })
})

describe('a plan bought for good', () => {
  /** One entity that owns `packs` and holds these subscriptions, and what the provider was asked to cancel. */
  function owner(packs: string[], subscriptions: Array<{ id: string, productId: string, status?: string, endedAt?: number, cancelAtPeriodEnd?: boolean }>) {
    const cancelled: string[] = []
    const calls: string[] = []
    const context = {
      components: { backend: { packs: { owned: 'packs.owned' } } },
      catalogIds: { free: 'free', plans: {} },
      reads: { ownSubscriptions: async () => subscriptions.map(subscription => ({ status: 'active', cancelAtPeriodEnd: false, ...subscription })) },
      adapter: {
        name: 'stripe',
        catalog: CATALOG,
        planAt: (_provider: string, productId: string) => (productId in CATALOG.plans ? productId : null),
        client: () => ({ cancelSubscription: async (id: string) => void cancelled.push(id) }),
      },
    } as unknown as Parameters<typeof createOwnedPacks>[0]
    const packsOwned = createOwnedPacks(context, { start: async () => calls.push('start') }, {
      planOwned: async (_ctx, _entityId, covers) => void calls.push(`passes of ${Object.keys(CATALOG.plans).filter(covers).join(', ')}`),
    })
    return { settle: () => packsOwned.settle({ runQuery: async () => packs.map(pack => row(pack)) } as never, 'org_1'), cancelled, calls }
  }

  it('ends the subscriptions it replaces, and leaves one that gives more, is over or ends already', async () => {
    const { settle, cancelled, calls } = owner(['lifetime'], [
      { id: 'sub_pro', productId: 'pro' },
      { id: 'sub_basic', productId: 'basic' },
      { id: 'sub_team', productId: 'team' },
      { id: 'sub_free', productId: 'free' },
      { id: 'sub_unknown', productId: 'gone' },
      { id: 'sub_ending', productId: 'pro', cancelAtPeriodEnd: true },
      { id: 'sub_over', productId: 'pro', status: 'canceled', endedAt: 1 },
    ])
    await settle()
    expect(cancelled).toEqual(['sub_pro', 'sub_basic'])
    // A pass of a plan it covers is over first, then the plan and its credits are written.
    expect(calls).toEqual(['passes of free, basic, pro', 'start'])
  })

  it('is no feature: one bought for good leaves passes and subscriptions as they are', async () => {
    const { settle, cancelled, calls } = owner(['export4k'], [{ id: 'sub_pro', productId: 'pro' }])
    await settle()
    expect([cancelled, calls]).toEqual([[], ['start']])
  })
})

/** A provider catalog in memory: what it holds, and each write it took. */
function fakeProvider(held: ProviderProduct[] = []) {
  const writes: string[] = []
  const client = {
    catalog: {
      list: async () => held.map(product => ({ ...product })),
      upsert: async (product: Omit<ProviderProduct, 'id' | 'archived'>) => {
        writes.push(`upsert ${product.key}`)
        return { ...product, id: `prod_${product.key}`, archived: false }
      },
      archive: async (id: string) => void writes.push(`archive ${id}`),
    },
  } as unknown as BillingProvider
  return { client, writes }
}
const options = { rootDir: '.', environment: 'sandbox' as const, accessToken: 'test_key', dryRun: false, adopt: {} }
const { export4k, lifetime } = CATALOG.packs
/** The packs sold for good alone. */
const PACKS: Catalog = { ...CATALOG, plans: { pro: CATALOG.plans.pro }, packs: { export4k, lifetime } }
const retired: Catalog = { ...PACKS, packs: { export4k, lifetime: { ...lifetime, retired: true } } }

describe('billing sync of a pack sold for good', () => {
  it('makes a one-time product of its name and price on Stripe, Dodo and Creem, like any pack\'s', () => {
    for (const provider of ['stripe', 'dodo', 'creem'] as const) {
      expect(adapterProducts(PACKS, provider).filter(({ interval }) => interval === null), provider).toEqual([
        expect.objectContaining({ key: 'export4k', name: 'Export in 4K', prices: [expect.objectContaining({ currency: 'usd', amount: 900 })] }),
        expect.objectContaining({ key: 'lifetime', name: 'Lifetime access', prices: [expect.objectContaining({ currency: 'usd', amount: 24900 })] }),
      ])
    }
  })

  it('takes a retired one off sale and keeps its id, and doctor asks none for it', async () => {
    const live: ProviderProduct = { id: 'prod_life', key: 'lifetime', name: 'Lifetime access', archived: false, interval: null, prices: [{ currency: 'usd', amount: 24900 }], trialDays: null }
    const { client, writes } = fakeProvider([live])
    const result = await syncAdapterCatalog(retired, { ...options, provider: 'dodo' }, client)
    expect(writes).toEqual(['upsert pro', 'upsert export4k', 'archive prod_life'])
    expect(result.ids.products).toEqual({ pro: 'prod_pro', export4k: 'prod_export4k', lifetime: 'prod_life' })
    // A gift of it is read by its key too.
    expect(result.ids.packs).toEqual(['export4k', 'lifetime'])
    expect(adapterProductKeys(retired)).toEqual(['pro', 'export4k'])
  })

  it('warns when one leaves the catalog: only the catalog says what its buyers own', async () => {
    const { client } = fakeProvider()
    const previous = { products: { export4k: 'prod_export4k' }, packs: ['export4k'], meters: {} }
    const result = await syncAdapterCatalog({ ...PACKS, packs: { lifetime } }, { ...options, provider: 'stripe', previous } as never, client)
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'warn', key: 'export4k', id: 'prod_export4k', note: expect.stringContaining('Put it back with `retired: true`') }))
  })

  it('refuses one nobody could use, before the provider hears of anything', async () => {
    const refused = (pack: NonNullable<Catalog['packs']>[string]) => () => refuseInvalidPacks({ ...CATALOG, packs: { odd: pack } })
    expect(refused({ name: 'Odd', price: 100 })).toThrow('packs.odd gives its buyer nothing')
    expect(refused({ name: 'Odd', price: 100, features: [] })).toThrow('gives its buyer nothing')
    expect(refused({ name: 'Odd', price: 100, features: ['export_4k', 'print'] })).toThrow('packs.odd sells print, which is no feature of the catalog — declare it in `features`')
    expect(refused({ name: 'Odd', price: 100, features: ['scan', 'print'] })).toThrow('sells scan, print, which are no features of the catalog — declare them')
    expect(refused({ name: 'Odd', price: 100, plan: 'gold' })).toThrow('sells plan \'gold\' for good, which the catalog does not declare')
    expect(refused({ name: 'Odd', price: 100, plan: 'free' })).toThrow('which is free: nobody needs to pay for it')
    expect(() => refuseInvalidPacks(CATALOG)).not.toThrow()
    const { client, writes } = fakeProvider()
    await expect(syncAdapterCatalog({ ...PACKS, packs: { odd: { name: 'Odd', price: 100 } } }, { ...options, provider: 'creem' }, client)).rejects.toThrow('gives its buyer nothing')
    expect(writes).toEqual([])
  })
})

describe('billing sync of a pack sold for good, on Polar', () => {
  afterEach(() => void vi.unstubAllGlobals())
  const page = (items: unknown[] = []) => ({ ok: true, value: { result: { items, pagination: { maxPage: 1 } } } }) as never

  /** Polar's catalog API holding these products, and what a sync makes there. */
  function polar(products: unknown[] = []) {
    const wire = polarWire({})
    vi.stubGlobal('fetch', wire.fetch)
    vi.mocked(wire.organizationsListOrganizations).mockResolvedValue(page([{ defaultPresentmentCurrency: 'usd' }]))
    for (const list of [wire.metersList, wire.benefitsList, wire.customFieldsList, wire.checkoutLinksList]) vi.mocked(list).mockResolvedValue(page())
    vi.mocked(wire.productsList).mockResolvedValue(page(products))
    vi.mocked(wire.metersCreate).mockResolvedValue({ ok: true, value: { id: 'mtr_1' } } as never)
    vi.mocked(wire.benefitsCreate).mockImplementation((async (payload: { metadata: { key: string } }) => ({ ok: true, value: { id: `ben_${payload.metadata.key}` } })) as never)
    vi.mocked(wire.productsCreate).mockImplementation((async (payload: { metadata: { key: string } }) => ({ ok: true, value: { id: `prod_${payload.metadata.key}` } })) as never)
    for (const update of [wire.productsUpdate, wire.productsUpdateBenefits]) vi.mocked(update).mockResolvedValue({ ok: true, value: {} } as never)
    return wire
  }

  it('attaches no benefit to it: the deployment keeps who owns it, on every provider alike', async () => {
    const wire = polar()
    const result = await syncBillingCatalog(PACKS, { ...options, provider: 'polar' })
    expect(wire.productsCreate).toHaveBeenCalledWith(expect.objectContaining({ name: 'Export in 4K', recurringInterval: null }))
    expect(vi.mocked(wire.productsUpdateBenefits).mock.calls.map(([{ id }]) => id)).toEqual(['prod_pro'])
    expect(result.ids.packs).toEqual(['export4k', 'lifetime'])
  })

  it('archives a retired one\'s product once, and creates none for one retired before its first sync', async () => {
    const product = (isArchived: boolean) => ({ id: 'prod_life', name: 'Lifetime access', recurringInterval: null, isArchived, prices: [{ amountType: 'fixed', priceAmount: 24900, priceCurrency: 'usd' }], metadata: { managedBy: 'nuxt-backend', key: 'lifetime' } })
    const archives = async (held: unknown[]) => {
      const wire = polar(held)
      const result = await syncBillingCatalog(retired, { ...options, provider: 'polar' })
      expect(vi.mocked(wire.productsCreate).mock.calls.map(([payload]) => payload.name)).not.toContain('Lifetime access')
      return { archived: vi.mocked(wire.productsUpdate).mock.calls.filter(([{ productUpdate }]) => (productUpdate as { isArchived?: boolean }).isArchived).map(([{ id }]) => id), id: result.ids.products.lifetime, log: result.log.find(({ key }) => key === 'lifetime') }
    }
    expect(await archives([product(false)])).toEqual({ archived: ['prod_life'], id: 'prod_life', log: expect.objectContaining({ action: 'archived' }) })
    expect(await archives([product(true)])).toMatchObject({ archived: [], id: 'prod_life' })
    expect(await archives([])).toEqual({ archived: [], id: undefined, log: expect.objectContaining({ action: 'warn', note: expect.stringContaining('retired before it was ever synced') }) })
  })

  it('adopts the product a retired one already has, and leaves it as it is', async () => {
    const wire = polar()
    const result = await syncBillingCatalog(retired, { ...options, provider: 'polar', adopt: { lifetime: 'prod_theirs' } })
    expect(result.ids.products.lifetime).toBe('prod_theirs')
    expect(result.log).toContainEqual(expect.objectContaining({ action: 'adopted', key: 'lifetime', id: 'prod_theirs' }))
    expect(wire.productsUpdate).not.toHaveBeenCalled()
  })

  it('refuses one nobody could use, before Polar hears of anything', async () => {
    const wire = polar()
    await expect(syncBillingCatalog({ ...PACKS, packs: { odd: { name: 'Odd', price: 100, plan: 'gold' } } }, { ...options, provider: 'polar' })).rejects.toThrow('packs.odd sells plan \'gold\' for good')
    for (const call of [wire.productsList, wire.metersCreate, wire.productsCreate]) expect(call).not.toHaveBeenCalled()
  })
})
