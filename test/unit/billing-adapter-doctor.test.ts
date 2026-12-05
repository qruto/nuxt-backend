import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { adapterBillingFindings, adapterIdFindings, adapterProductKeys, adapterProviderOf } from '../../src/cli/billing/adapter-doctor'
import { productionBillingLaunch } from '../../src/cli/billing/launch'
import { runDoctorChecks } from '../../src/doctor'
import type { BillingCatalog } from '../../src/convex/catalog'

// Doctor on Stripe, Dodo and Creem: the catalog against billing.products.ts,
// the key against the environment billed, and the catalog's promotions,
// which are Polar's.

const CATALOG: BillingCatalog = {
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

/** An app whose backend/billing.products.ts holds `products` (or this source), or none at all. */
function app(products?: object | string): string {
  const root = mkdtempSync(join(tmpdir(), 'adapter-doctor-'))
  roots.push(root)
  writeFileSync(join(root, 'convex.json'), JSON.stringify({ functions: 'backend/' }))
  mkdirSync(join(root, 'backend'))
  writeFileSync(join(root, 'backend', 'billing.catalog.ts'), `export default ${JSON.stringify(CATALOG)}\n`)
  if (products) writeFileSync(join(root, 'backend', 'billing.products.ts'), typeof products === 'string' ? products : `export const products = ${JSON.stringify(products)}\n`)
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
    const [dodo] = await adapterIdFindings(app({ sandbox: { studio: 'price_s' } }), CATALOG, 'dodo', 'sandbox')
    expect(dodo).toMatchObject({ status: 'fail' })
  })

  it('warns at a sandbox gap, fails at a launched production\'s, and warns before the launch', async () => {
    const root = app({ sandbox: { studio: 'pdt_1' }, production: {} })
    const [sandbox] = await adapterIdFindings(root, CATALOG, 'dodo', 'sandbox')
    expect(sandbox).toMatchObject({ status: 'warn' })
    expect(sandbox!.message).toMatch(/studio:year, credits100/)
    expect((await adapterIdFindings(root, CATALOG, 'dodo', 'production'))[0]).toMatchObject({ status: 'fail' })
    expect((await adapterIdFindings(root, CATALOG, 'dodo', 'production', false))[0]).toMatchObject({ status: 'warn' })
    expect((await adapterIdFindings(app(), CATALOG, 'creem', 'sandbox'))[0]).toMatchObject({ status: 'warn' })
  })

  it('fails a billing.products.ts that does not load, rather than reading it as empty', async () => {
    const [ids] = await adapterIdFindings(app('throw new Error(\'boom\')\n'), CATALOG, 'stripe', 'sandbox')
    expect(ids).toMatchObject({ status: 'fail' })
    expect(ids!.message).toMatch(/does not load \(boom\)/)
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
    expect(ids(await adapterBillingFindings(misshapen, CATALOG, { BILLING_ACCESS_TOKEN: 'sk_test_1' }, 'stripe', 'sandbox', { prod: true }))).toEqual(['billing-meter-usage:pass'])
  })

  it('warns at a meter nothing funds, as on Polar', async () => {
    const funded: BillingCatalog = { ...CATALOG, meters: { credits: {}, minutes: {} } }
    const meter = (await adapterBillingFindings(root, funded, {}, 'stripe', 'sandbox')).find(entry => entry.id === 'billing-meter-usage')
    expect(meter).toMatchObject({ status: 'warn' })
    expect(meter!.message).toMatch(/minutes/)
  })

  it('names the catalog\'s running promotions as Polar\'s', async () => {
    const promoted: BillingCatalog = { ...CATALOG, discounts: { launch: { name: 'Launch', duration: 'once', code: 'LAUNCH', percentOff: 20, products: { plans: ['studio'] } }, old: { name: 'Old', duration: 'once', code: 'OLD', percentOff: 10, retired: true, products: { plans: ['studio'] } } } }
    const findings = await adapterBillingFindings(root, promoted, {}, 'stripe', 'sandbox')
    const promotions = findings.find(entry => entry.id === 'billing-adapter-promotions')
    expect(promotions).toMatchObject({ status: 'warn' })
    expect(promotions!.message).toMatch(/\(launch\)/)
  })

  it('names a plan still sold that prices usage past its credits, which nothing bills there', async () => {
    const usage = [{ meter: 'credits', unitAmount: 5 }]
    const metered: BillingCatalog = { ...CATALOG, plans: { ...CATALOG.plans, studio: { ...CATALOG.plans!.studio!, usage }, legacy: { ...CATALOG.plans!.legacy!, usage } } }
    const found = (await adapterBillingFindings(root, metered, {}, 'dodo', 'sandbox')).find(entry => entry.id === 'billing-adapter-usage')
    expect(found).toMatchObject({ status: 'warn', message: expect.stringMatching(/^studio prices usage past the credits .* on Dodo Payments a spend with `allowOverage` takes the balance below zero for free\.$/) })
    expect((await adapterBillingFindings(root, CATALOG, {}, 'dodo', 'sandbox')).some(entry => entry.id === 'billing-adapter-usage')).toBe(false)
  })
})

describe('the production launch on an adapter provider', () => {
  it('reads production\'s ids from billing.products.ts', async () => {
    const launched = app({ production: { studio: 'price_live' } })
    expect(await productionBillingLaunch(launched, ['BILLING_ACCESS_TOKEN'], 'stripe')).toEqual({ launched: true })
    expect(await productionBillingLaunch(app({ production: {} }), ['BILLING_ACCESS_TOKEN'], 'stripe')).toEqual({ launched: false, reason: 'no_catalog' })
    expect(await productionBillingLaunch(app('throw new Error(\'boom\')\n'), ['BILLING_ACCESS_TOKEN'], 'stripe')).toBeNull()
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
