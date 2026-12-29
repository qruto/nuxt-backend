import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { adapterBillingFindings, adapterIdFindings, adapterProductKeys, adapterProviderOf, polarIdFindings } from '../../src/cli/billing/adapter-doctor'
import { productionBillingLaunch } from '../../src/cli/billing/launch'
import { runDoctorChecks } from '../../src/diagnostics/engine'
import { billingCatalogFindings } from '../../src/diagnostics/checks/billing'
import type { Catalog } from '#hub/catalog'

// Doctor on Stripe, Dodo and Creem: the catalog against billing.generated.ts,
// the key against the environment billed, and the catalog's promotions,
// which are Polar's.

const CATALOG: Catalog = {
  currency: 'usd',
  meters: { credits: {} },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 30 } },
    studio: { name: 'Studio', prices: { month: 1200, year: 12000 } },
    legacy: { name: 'Legacy', prices: { month: 900 }, retired: true },
  },
  packs: { credits100: { name: '100 credits', price: 500, credits: { meter: 'credits', units: 100 } } },
}

const roots: string[] = []
afterAll(() => roots.forEach(root => rmSync(root, { recursive: true, force: true })))

/** An app whose backend/billing.generated.ts holds these ids by environment for one provider (or this source), or none at all. */
function app(products?: object | string, provider = 'stripe'): string {
  const root = mkdtempSync(join(tmpdir(), 'adapter-doctor-'))
  roots.push(root)
  writeFileSync(join(root, 'convex.json'), JSON.stringify({ functions: 'backend/' }))
  mkdirSync(join(root, 'backend'))
  writeFileSync(join(root, 'backend', 'billing.catalog.ts'), `export default ${JSON.stringify(CATALOG)}\n`)
  const generated = (ids: object) => Object.fromEntries(Object.entries(ids).map(([environment, products]) => [environment, { [provider]: { products, meters: {} } }]))
  if (products) writeFileSync(join(root, 'backend', 'billing.generated.ts'), typeof products === 'string' ? products : `export const products = ${JSON.stringify(generated(products))}\n`)
  return root
}

const STRIPE_SANDBOX = { 'studio': 'price_s', 'studio:year': 'price_sy', 'credits100': 'price_c' }

describe('the provider doctor reads', () => {
  it('is an adapter provider only for Stripe, Dodo and Creem', () => {
    expect(adapterProviderOf({ BILLING_PROVIDER: 'stripe' })).toBe('stripe')
    expect(adapterProviderOf({ BILLING_PROVIDER: ' Dodo ' })).toBe('dodo')
    expect(adapterProviderOf({})).toBeNull()
    expect(adapterProviderOf({ BILLING_PROVIDER: 'polar' })).toBeNull()
    expect(adapterProviderOf({ BILLING_PROVIDER: 'paddle' })).toBeNull()
  })

  it('asks an id for each paid plan price still sold and each pack, never the free plan', () => {
    expect(adapterProductKeys(CATALOG)).toEqual(['studio', 'studio:year', 'credits100'])
  })
})

describe('billing-adapter-ids', () => {
  it('passes with every id in the environment billed, and says Polar\'s checks do not apply', async () => {
    const [ids] = await adapterIdFindings(app({ sandbox: STRIPE_SANDBOX }), CATALOG, 'stripe', 'sandbox')
    expect(ids).toMatchObject({ id: 'billing-adapter-ids', status: 'pass' })
    expect(ids!.message).toMatch(/Polar's organization do not apply/)
  })

  it('fails a Stripe product id where its price id belongs, and a Dodo id of another shape', async () => {
    const [stripe] = await adapterIdFindings(app({ sandbox: { ...STRIPE_SANDBOX, studio: 'prod_s' } }), CATALOG, 'stripe', 'sandbox')
    expect(stripe).toMatchObject({ status: 'fail' })
    expect(stripe!.message).toMatch(/studio \(prod_s\).*price id/)
    const [dodo] = await adapterIdFindings(app({ sandbox: { studio: 'price_s' } }, 'dodo'), CATALOG, 'dodo', 'sandbox')
    expect(dodo).toMatchObject({ status: 'fail' })
  })

  it('warns at a sandbox gap, fails at a launched production\'s, and warns before the launch', async () => {
    const root = app({ sandbox: { studio: 'pdt_1' }, production: {} }, 'dodo')
    const [sandbox] = await adapterIdFindings(root, CATALOG, 'dodo', 'sandbox')
    expect(sandbox).toMatchObject({ status: 'warn' })
    expect(sandbox!.message).toMatch(/studio:year, credits100/)
    expect((await adapterIdFindings(root, CATALOG, 'dodo', 'production'))[0]).toMatchObject({ status: 'fail' })
    expect((await adapterIdFindings(root, CATALOG, 'dodo', 'production', false))[0]).toMatchObject({ status: 'warn' })
    expect((await adapterIdFindings(app(), CATALOG, 'creem', 'sandbox'))[0]).toMatchObject({ status: 'warn' })
  })

  it('fails a billing.generated.ts that does not load, rather than reading it as empty', async () => {
    const [ids] = await adapterIdFindings(app('throw new Error(\'boom\')\n'), CATALOG, 'stripe', 'sandbox')
    expect(ids).toMatchObject({ status: 'fail' })
    expect(ids!.message).toMatch(/does not load \(boom\)/)
  })

  it('reads only the ids of the provider billed: another provider\'s on the same deployment are not its own (review of A3b1)', async () => {
    const root = app({ sandbox: STRIPE_SANDBOX })
    expect((await adapterIdFindings(root, CATALOG, 'stripe', 'sandbox'))[0]).toMatchObject({ status: 'pass' })
    expect((await adapterIdFindings(root, CATALOG, 'creem', 'sandbox'))[0]).toMatchObject({ status: 'warn', message: expect.stringContaining('no sandbox id for studio, studio:year, credits100') })
  })

  it('checks Polar\'s ids for Polar\'s shape, a UUID, and says nothing of ids that have it (review of A3b1)', async () => {
    expect(await polarIdFindings(app({ sandbox: { studio: '498851d1-0c19-4df0-8ea9-c822f8c76653' } }, 'polar'), 'sandbox')).toEqual([])
    const [misshapen] = await polarIdFindings(app({ sandbox: { studio: 'price_s' } }, 'polar'), 'sandbox')
    expect(misshapen).toMatchObject({ id: 'billing-adapter-ids', status: 'fail', message: expect.stringContaining('studio (price_s) for Polar') })
    // Stripe's ids are Stripe's: nothing of Polar's to check.
    expect(await polarIdFindings(app({ sandbox: STRIPE_SANDBOX }), 'sandbox')).toEqual([])
  })
})

describe('billing-adapter-token and billing-adapter-promotions', () => {
  const root = app({ sandbox: STRIPE_SANDBOX })
  const ids = (findings: Awaited<ReturnType<typeof adapterBillingFindings>>) => findings.map(entry => `${entry.id}:${entry.status}`)

  it('takes a Stripe test key for the sandbox and a live one for production, and nothing else', async () => {
    expect(ids(await adapterBillingFindings(root, CATALOG, { BILLING_ACCESS_TOKEN: 'rk_test_1' }, 'stripe', 'sandbox'))).toEqual(['billing-meter-usage:pass', 'billing-adapter-ids:pass'])
    expect(ids(await adapterBillingFindings(root, CATALOG, { BILLING_ACCESS_TOKEN: 'sk_live_1' }, 'stripe', 'sandbox'))).toContain('billing-adapter-token:fail')
    expect(ids(await adapterBillingFindings(root, CATALOG, { BILLING_ACCESS_TOKEN: 'sk_test_1' }, 'stripe', 'production'))).toContain('billing-adapter-token:fail')
    expect(ids(await adapterBillingFindings(root, CATALOG, { BILLING_ACCESS_TOKEN: 'polar_oat_1' }, 'stripe', 'sandbox'))).toContain('billing-adapter-token:fail')
  })

  it('takes a Creem test key for the sandbox only, and any Dodo key', async () => {
    expect(ids(await adapterBillingFindings(root, CATALOG, { BILLING_ACCESS_TOKEN: 'creem_1' }, 'creem', 'sandbox'))).toContain('billing-adapter-token:fail')
    expect(ids(await adapterBillingFindings(root, CATALOG, { BILLING_ACCESS_TOKEN: 'creem_test_1' }, 'creem', 'production'))).toContain('billing-adapter-token:fail')
    expect(ids(await adapterBillingFindings(root, CATALOG, { BILLING_ACCESS_TOKEN: 'anything' }, 'dodo', 'sandbox'))).not.toContain('billing-adapter-token:fail')
  })

  it('leaves the local ids and key alone under --prod, whose production checks read production\'s', async () => {
    const misshapen = app({ sandbox: { studio: 'prod_s' } })
    expect(ids(await adapterBillingFindings(misshapen, CATALOG, { BILLING_ACCESS_TOKEN: 'sk_test_1' }, 'stripe', 'sandbox', { prod: true }))).toEqual(['billing-meter-usage:pass', 'billing-customer-emails:warn'])
  })

  it('reminds of the provider\'s failed-payment emails for production, where a plan is sold', async () => {
    const reminder = async (name: 'stripe' | 'dodo' | 'creem', catalog = CATALOG, prod = true) =>
      (await adapterBillingFindings(root, catalog, {}, name, 'sandbox', { prod })).find(entry => entry.id === 'billing-customer-emails')
    expect((await reminder('stripe'))?.fixHint).toContain('Revenue recovery')
    expect((await reminder('dodo'))?.fixHint).toContain('Subscription Dunning')
    expect((await reminder('creem'))?.fixHint).toContain('billing:event')
    expect(await reminder('dodo', CATALOG, false)).toBeUndefined()
    // Packs alone never renew.
    expect(await reminder('dodo', { ...CATALOG, plans: { free: CATALOG.plans!.free! } })).toBeUndefined()
  })

  it('warns at a meter nothing funds, as on Polar', async () => {
    const funded: Catalog = { ...CATALOG, meters: { credits: {}, minutes: {} } }
    const meter = (await adapterBillingFindings(root, funded, {}, 'stripe', 'sandbox')).find(entry => entry.id === 'billing-meter-usage')
    expect(meter).toMatchObject({ status: 'warn' })
    expect(meter!.message).toMatch(/minutes/)
  })

  it('names the catalog\'s running promotions: not synced yet on Stripe, not sold on Dodo', async () => {
    const promoted: Catalog = { ...CATALOG, discounts: { launch: { name: 'Launch', duration: 'once', code: 'LAUNCH', percentOff: 20, products: { plans: ['studio'] } }, old: { name: 'Old', duration: 'once', code: 'OLD', percentOff: 10, retired: true, products: { plans: ['studio'] } } } }
    const promotionsOn = async (provider: 'stripe' | 'dodo') => (await adapterBillingFindings(root, promoted, {}, provider, 'sandbox')).find(entry => entry.id === 'billing-adapter-promotions')
    expect(await promotionsOn('stripe')).toMatchObject({ status: 'warn', message: expect.stringContaining('promotion launch:'), fixHint: expect.stringContaining('billing sync') })
    promoted.discounts!.launch!.endsAt = '2026-01-01'
    expect(await promotionsOn('stripe')).toBeUndefined()
    delete promoted.discounts!.launch!.endsAt
    expect(await promotionsOn('dodo')).toMatchObject({ status: 'warn', message: expect.stringContaining('(launch)'), fixHint: expect.stringContaining('discountCode') })
  })

  it('names a plan still sold that prices usage past its credits, which nothing bills there', async () => {
    const usage = [{ meter: 'credits', unitAmount: 5 }]
    const metered: Catalog = { ...CATALOG, plans: { ...CATALOG.plans, studio: { ...CATALOG.plans!.studio!, usage }, legacy: { ...CATALOG.plans!.legacy!, usage } } }
    const found = (await adapterBillingFindings(root, metered, {}, 'dodo', 'sandbox')).find(entry => entry.id === 'billing-adapter-usage')
    expect(found).toMatchObject({ status: 'warn', message: expect.stringMatching(/^studio prices usage past the credits .* on Dodo Payments a spend with `allowOverage` takes the balance below zero for free\.$/) })
    expect((await adapterBillingFindings(root, CATALOG, {}, 'dodo', 'sandbox')).some(entry => entry.id === 'billing-adapter-usage')).toBe(false)
  })
})

describe('the production launch on an adapter provider', () => {
  it('reads production\'s ids from billing.generated.ts', async () => {
    const launched = app({ production: { studio: 'price_live' } })
    expect(await productionBillingLaunch(launched, ['BILLING_ACCESS_TOKEN'], 'stripe')).toEqual({ launched: true })
    // Polar's production has no ids of its own here: Stripe's never stand in for them.
    expect(await productionBillingLaunch(launched, ['BILLING_ACCESS_TOKEN'], 'polar')).toEqual({ launched: false, reason: 'no_catalog' })
    expect(await productionBillingLaunch(app({ production: {} }), ['BILLING_ACCESS_TOKEN'], 'stripe')).toEqual({ launched: false, reason: 'no_catalog' })
    expect(await productionBillingLaunch(app('throw new Error(\'boom\')\n'), ['BILLING_ACCESS_TOKEN'])).toBeNull()
  })
})

describe('doctor --prod on an adapter provider', () => {
  const run = (root: string, billingProvider: string) => runDoctorChecks(root, {
    prod: true,
    only: ['billing'],
    deployedNames: ['AUTH_SECRET', 'SITE_URL', 'BILLING_ACCESS_TOKEN', 'BILLING_PROVIDER'],
    posture: Promise.resolve({ environment: 'production', siteOrigin: 'unset', email: 'unset', billingProvider } as never),
  })

  it('takes the provider production names, not the local one', async () => {
    const root = app({ production: { studio: 'price_live' } })
    const ids = (await run(root, 'stripe')).filter(entry => entry.id === 'billing-adapter-ids')
    expect(ids).toEqual([expect.objectContaining({ status: 'fail' })])
    expect(ids[0]!.message).toMatch(/no production id for studio:year, credits100/)
    expect((await run(root, 'unset')).find(entry => entry.id === 'billing-adapter-ids')).toBeUndefined()
  })
})

describe('billing set up with no catalog', () => {
  /** An app with a backend folder and no billing.catalog.ts. */
  const bare = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'adapter-doctor-'))
    roots.push(root)
    writeFileSync(join(root, 'convex.json'), JSON.stringify({ functions: 'backend/' }))
    mkdirSync(join(root, 'backend'))
    return root
  }

  it('warns that nothing is for sale once a provider is set up, and says nothing of an app that bills nothing', async () => {
    const root = bare()
    for (const env of [{ BILLING_ACCESS_TOKEN: 'sk_test_1', BILLING_PROVIDER: 'stripe' }, { BILLING_ACCESS_TOKEN: 'polar_oat_1' }, { BILLING_PROVIDER: 'dodo' }]) {
      const findings = await billingCatalogFindings(root, env)
      expect(findings, JSON.stringify(env)).toEqual([expect.objectContaining({ id: 'billing-catalog-missing', status: 'warn', message: expect.stringContaining('nothing is for sale') })])
    }
    expect(await billingCatalogFindings(root, { BILLING_ACCESS_TOKEN: undefined }, { deployed: Promise.resolve(['BILLING_ACCESS_TOKEN']) })).toEqual([expect.objectContaining({ id: 'billing-catalog-missing' })])
    expect(await billingCatalogFindings(root, {})).toEqual([])
  })
})
