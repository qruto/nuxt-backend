import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { syncBillingCatalog } from '../../src/cli/billing'
import { collectBillingFindings, readBillingOrganizationState, readMeterUsage } from '../../src/cli/billing/doctor'
import { createPolarFake, type PolarFake } from '../fixtures/polar-fake/server'
import { stableId } from '../fixtures/polar-fake/state'
import type { BillingCatalog } from '#hub/catalog'

// `billing sync` against what the organization already holds, on the fake
// provider through the package's fetch client: a plan product found by its key gets
// the catalog's features it lacks attached (and the doctor says which ones
// are missing); the credit benefits an earlier sync attached are detached,
// and a merchant's own never (and the doctor says which products still
// carry one); and a catalog with no price in the organization's default
// currency is refused before anything is created (and the doctor says so),
// while the free plan and a plan's pass are priced at nothing in that
// currency by the sync itself.

const BASE = 'http://127.0.0.1:4749'
const root = join(import.meta.dirname, '../..')

let fake: PolarFake

beforeEach(() => {
  fake = createPolarFake({ baseUrl: BASE, fetcher: async () => new Response('Accepted', { status: 202 }) })
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => fake.handle(new Request(input, init)))
})

afterEach(async () => {
  await fake.idle()
  fake.close()
  vi.unstubAllGlobals()
})

const sync = (catalog: BillingCatalog, extra: { dryRun?: boolean } = {}) =>
  syncBillingCatalog(catalog, { rootDir: root, provider: 'polar', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: extra.dryRun ?? false, adopt: {} })

const benefitOf = (key: string) => Object.values(fake.state.benefits).find(benefit => benefit.metadata.key === key)
const productOf = (key: string, interval = 'month') => Object.values(fake.state.products).find(product => product.metadata.key === key && (product.metadata.interval ?? interval) === interval)!
const currencies = (key: string) => productOf(key).prices.map(price => `${price.priceCurrency} ${price.priceAmount}`).sort()
const findings = async (catalog: BillingCatalog) =>
  collectBillingFindings(catalog, await readBillingOrganizationState({ provider: 'polar', accessToken: 'polar_oat_fake', environment: 'sandbox' }), { tokenPresent: true })
const findingOf = async (catalog: BillingCatalog, id: string) => (await findings(catalog)).find(found => found.id === id)

const METERED = { meters: { credits: { eventName: 'credits', property: 'amount' } } } satisfies BillingCatalog

/** A credit benefit on the products of `plan`'s catalog, as a sync before the credit ledger attached it (`managedBy`), or as a merchant made one of their own. */
function creditBenefit(key: string, units: number, own = false) {
  const meterId = Object.values(fake.state.meters)[0]!.id
  const id = stableId('benefit', key)
  fake.state.benefits[id] = { id, type: 'meter_credit', description: `${units} credits`, properties: { units, rollover: false, meterId }, metadata: own ? { campaign: key } : { managedBy: 'nuxt-backend', key }, createdAt: Date.now(), modifiedAt: null }
  return id
}

describe('billing sync, with a plan product that exists already', () => {
  it('attaches a feature a plan gained later, beside its quotas, keeping what the product carried', async () => {
    const before: BillingCatalog = { ...METERED, plans: { pro: { name: 'Pro', prices: { month: 2900 }, credits: { meter: 'credits', units: 100 } } } }
    await sync(before)
    // Credits are no benefit: the product starts with none.
    expect(productOf('pro').benefitIds).toEqual([])
    const after: BillingCatalog = {
      ...METERED,
      plans: { pro: { name: 'Pro', prices: { month: 2900 }, credits: { meter: 'credits', units: 100 }, features: ['priority'], quotas: { projects: 10 } } },
      features: { priority: { description: 'Priority support' } },
      quotas: { projects: { description: 'Projects' } },
    }
    expect(await findingOf(after, 'billing-plan-benefits')).toMatchObject({ status: 'warn', message: expect.stringContaining('product pro lacks priority') })
    const preview = await sync(after, { dryRun: true })
    // A feature not made yet has no id to name: the dry run lists it as a benefit it would create.
    expect(preview.log).toContainEqual(expect.objectContaining({ action: 'would-create', kind: 'feature', key: 'priority' }))
    const { log } = await sync(after)
    expect(log).toContainEqual(expect.objectContaining({ action: 'attached', kind: 'feature', key: 'priority', note: 'to product pro' }))
    expect(log).toContainEqual(expect.objectContaining({ action: 'updated', kind: 'product', key: 'pro', note: expect.stringContaining('quotas') }))
    expect(productOf('pro').benefitIds.sort()).toEqual([benefitOf('priority')!.id, benefitOf('pro-quotas')!.id].sort())
    expect(await findingOf(after, 'billing-plan-benefits')).toMatchObject({ status: 'pass' })
    // Attached once: the next run finds it there.
    const again = await sync(after)
    expect(again.log.filter(entry => entry.action === 'attached')).toEqual([])
  })

  it('names a feature it would attach on a dry run, and attaches nothing', async () => {
    const catalog: BillingCatalog = { ...METERED, plans: { pro: { name: 'Pro', prices: { month: 2900 }, features: ['priority'] } }, features: { priority: { description: 'Priority support' } } }
    await sync(catalog)
    // The feature exists, and the product lost it in the dashboard since.
    productOf('pro').benefitIds = []
    const { log } = await sync(catalog, { dryRun: true })
    expect(log).toContainEqual(expect.objectContaining({ action: 'would-attach', kind: 'feature', key: 'priority', note: 'to product pro' }))
    expect(productOf('pro').benefitIds).toEqual([])
  })
})

describe('billing sync, with credit benefits an earlier sync attached', () => {
  const CATALOG: BillingCatalog = {
    ...METERED,
    plans: { pro: { name: 'Pro', prices: { month: 2900 }, credits: { meter: 'credits', units: 100 } } },
    packs: { credits100: { name: '100 credits', price: 500, credits: { meter: 'credits', units: 100 } } },
  }

  it('detaches the package\'s from each product, lists each, and leaves a merchant\'s own where it is', async () => {
    await sync(CATALOG)
    const planCredits = creditBenefit('pro-credits', 100)
    const packCredits = creditBenefit('credits100-credits', 100)
    const own = creditBenefit('launch-bonus', 25, true)
    productOf('pro').benefitIds = [planCredits, own]
    productOf('credits100').benefitIds = [packCredits]
    expect(await findingOf(CATALOG, 'billing-credit-benefits')).toMatchObject({ status: 'warn', message: expect.stringMatching(/^credits100, pro still carry a credit benefit the package attached/) })

    // A dry run lists each, and changes nothing.
    const preview = await sync(CATALOG, { dryRun: true })
    expect(preview.log.filter(entry => entry.action === 'would-detach').map(entry => [entry.key, entry.id]).sort()).toEqual([['credits100-credits', packCredits], ['pro-credits', planCredits]])
    expect(productOf('pro').benefitIds).toEqual([planCredits, own])
    expect(productOf('credits100').benefitIds).toEqual([packCredits])

    const { log } = await sync(CATALOG)
    expect(log.filter(entry => entry.action === 'detached')).toEqual(expect.arrayContaining([
      { action: 'detached', kind: 'feature', key: 'pro-credits', id: planCredits, note: 'from product pro: the credit ledger grants these credits' },
      { action: 'detached', kind: 'feature', key: 'credits100-credits', id: packCredits, note: 'from product credits100: the credit ledger grants these credits' },
    ]))
    expect(log.filter(entry => entry.action === 'detached')).toHaveLength(2)
    expect(productOf('pro').benefitIds).toEqual([own])
    expect(productOf('credits100').benefitIds).toEqual([])
    // The package's benefits stay at the provider, granting nothing: never deleted.
    expect(fake.state.benefits[planCredits]).toBeDefined()
    expect(await findingOf(CATALOG, 'billing-credit-benefits')).toBeUndefined()
    // Nothing left to detach on the next run.
    expect((await sync(CATALOG)).log.filter(entry => entry.action === 'detached')).toEqual([])
  })
})

describe('the meter mirror\'s provider side (readMeterUsage)', () => {
  it('totals each meter\'s ingested usage from its own start, summed or counted as the meter aggregates, and leaves out a meter it was not asked for', async () => {
    const { ids } = await sync({ meters: { credits: { eventName: 'credits', property: 'amount' }, calls: { eventName: 'calls', aggregation: 'count' }, other: { eventName: 'other' } } })
    const sum = ids.meters.credits!.meterId
    const count = ids.meters.calls!.meterId
    const at = (day: number) => Date.UTC(2026, 11, day)
    const event = (name: string, day: number, amount: number) => ({ id: `evt_${name}_${day}`, name, customerId: null, externalCustomerId: 'org_1', externalId: null, metadata: { amount }, timestamp: at(day) })
    fake.state.events.push(event('credits', 1, 4), event('credits', 3, 2.5), event('credits', 5, 1), event('calls', 2, 9), event('calls', 4, 9), event('other', 3, 1))

    const read = await readMeterUsage({ provider: 'polar', accessToken: 'polar_oat_fake', environment: 'sandbox' }, { [sum]: at(2), [count]: at(1) }, at(6))
    // Only the credits from Dec 2 on (2.5 + 1); every call event, counted, not summed.
    expect(read).toEqual({ [sum]: { total: 3.5, counts: false }, [count]: { total: 2, counts: true } })
  })

  it('reads nothing when the provider refuses the token', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'invalid_token' }), { status: 401, headers: { 'content-type': 'application/json' } }))
    expect(await readMeterUsage({ provider: 'polar', accessToken: 'polar_oat_revoked', environment: 'sandbox' }, { mtr: 0 }, Date.now())).toBeNull()
  })
})

describe('billing sync, against the organization\'s default currency', () => {
  const PINNED: BillingCatalog = {
    ...METERED,
    currency: 'usd',
    plans: {
      free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 30 } },
      studio: { name: 'Studio', prices: { month: 1200 }, credits: { meter: 'credits', units: 400 }, gift: { months: [1] } },
    },
    packs: { credits100: { name: '100 credits', price: 500, credits: { meter: 'credits', units: 100 } } },
  }

  beforeEach(() => {
    fake.state.organization.defaultPresentmentCurrency = 'eur'
  })

  it('refuses a catalog that prices a plan or a pack in another currency alone, in one line, before it creates anything', async () => {
    const refused = await sync(PINNED).then(() => null, (error: Error) => error.message)
    expect(refused).toBe('[nuxt-backend] billing sync: the organization\'s default currency is eur, and plans.studio, packs.credits100 have no price in it: the provider makes no product without one. Add eur to their prices (`prices: { usd: …, eur: … }`), or change the organization\'s default currency in the provider dashboard.')
    expect(refused).not.toContain('\n')
    expect(Object.keys(fake.state.meters)).toEqual([])
    expect(Object.keys(fake.state.benefits)).toEqual([])
    expect(Object.keys(fake.state.products)).toEqual([])
    expect(await findingOf(PINNED, 'billing-currency')).toMatchObject({ status: 'warn', message: expect.stringContaining('plans.studio, packs.credits100 have no price in it') })
  })

  it('makes every product once the catalog prices it too, the free plan at nothing in it', async () => {
    const both: BillingCatalog = {
      ...PINNED,
      plans: { ...PINNED.plans, studio: { ...PINNED.plans!.studio!, prices: { usd: { month: 1200 }, eur: { month: 1100 } } } },
      packs: { credits100: { ...PINNED.packs!.credits100!, price: { usd: 500, eur: 450 } } },
    }
    const { ids } = await sync(both)
    expect(currencies('free')).toEqual(['eur 0', 'usd 0'])
    expect(currencies('studio')).toEqual(['eur 1100', 'usd 1200'])
    expect(currencies('studio-gift-1')).toEqual(['eur 1100', 'usd 1200'])
    expect(currencies('credits100')).toEqual(['eur 450', 'usd 500'])
    expect(productOf('credits100-gift')).toBeUndefined()
    expect(ids).toMatchObject({ free: 'free', currency: 'usd' })
    expect(await findingOf(both, 'billing-currency')).toMatchObject({ status: 'pass' })
  })

  it('adds the organization\'s currency at nothing to a free product made in another one', async () => {
    fake.state.organization.defaultPresentmentCurrency = 'usd'
    const free: BillingCatalog = { ...METERED, currency: 'usd', plans: { free: { name: 'Free', prices: { month: 0 } } } }
    await sync(free)
    expect(currencies('free')).toEqual(['usd 0'])
    fake.state.organization.defaultPresentmentCurrency = 'eur'
    const { log } = await sync(free)
    expect(log).toContainEqual(expect.objectContaining({ action: 'updated', kind: 'product', key: 'free', note: expect.stringContaining('eur') }))
    expect(currencies('free')).toEqual(['eur 0', 'usd 0'])
  })
})
