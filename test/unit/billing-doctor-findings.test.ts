import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runConvex } from '#hub/convex-cli'
import { failedEffectFindings, unreadableDeliveryFindings } from '../../src/diagnostics/checks/billing'
import { collectBillingFindings, productionCatalogFindings, type BillingOrganizationState } from '../../src/cli/billing/doctor'
import type { Catalog } from '#hub/catalog'

// Three of `doctor`'s billing findings, from what a person reads in them:
// the plan gift products the provider holds, whether production has an
// id for everything the catalog sells, and the effects that ran out of tries. The id map is a real file in a
// throwaway project.

vi.mock('#hub/convex-cli', async original => ({ ...await original<typeof import('#hub/convex-cli')>(), runConvex: vi.fn() }))

let root: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'billing-doctor-findings-')))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', private: true }))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** An organization in good order, holding the given products. */
function organization(productByKey: BillingOrganizationState['productByKey']): BillingOrganizationState {
  return {
    slug: 'acme',
    allowMultipleSubscriptions: false,
    prorationBehavior: 'invoice',
    benefitRevocationGracePeriod: 0,
    preventTrialAbuse: true,
    customerEmailsOff: [],
    portal: { updatePlan: true, pause: false },
    featureKindByKey: {},
    productByKey,
  }
}

const giftCatalog = { plans: { pro: { name: 'Pro', prices: { month: 900 }, gift: { months: [12, 3] } } } } as unknown as Catalog
const purchase = { visibility: 'private', prices: { usd: 2700 }, benefits: 0 }
/** A plan's own product, as `billing sync` makes it: what a pass of the plan reads its features from. */
const planProduct = { visibility: 'public', prices: { usd: 900 }, benefits: 1 }
const giftFinding = (catalog: Catalog, state: BillingOrganizationState) => collectBillingFindings(catalog, state, { tokenPresent: true }).find(entry => entry.id === 'billing-gift-products')

describe('doctor\'s plan gift products', () => {
  it('passes when each gifted plan has a private gift product per length, with no pass product at all', () => {
    expect(giftFinding(giftCatalog, organization({ 'pro': planProduct, 'pro-gift-3': purchase, 'pro-gift-12': purchase }))).toMatchObject({ status: 'pass' })
  })

  it('warns of a gifted plan with no product of its own, which a running pass would read as the free plan', () => {
    const found = giftFinding(giftCatalog, organization({ 'pro-gift-3': purchase, 'pro-gift-12': purchase }))
    expect(found).toMatchObject({ status: 'warn' })
    expect(found!.message).toBe('pro has no plan product, so a pass of it grants none of the plan — gifts of that plan may be refused, or grant their purchaser the plan, and a pass of a plan with no product runs on the free plan.')
  })

  it.each([
    ['no gift product for a length', { 'pro-gift-12': purchase }, 'pro has no 3-month gift product'],
    ['a public gift product', { 'pro-gift-3': { ...purchase, visibility: 'public' }, 'pro-gift-12': purchase }, 'pro\'s 3-month gift product is not private'],
    ['a gift product that grants the plan to its buyer', { 'pro-gift-3': purchase, 'pro-gift-12': { ...purchase, benefits: 1 } }, 'pro\'s 12-month gift product carries benefits, which its purchaser would receive'],
  ])('warns of %s, naming it', (_case, products, problem) => {
    const found = giftFinding(giftCatalog, organization({ pro: planProduct, ...products } as BillingOrganizationState['productByKey']))
    expect(found).toMatchObject({ status: 'warn' })
    expect(found!.message).toBe(`${problem} — gifts of that plan may be refused, or grant their purchaser the plan, and a pass of a plan with no product runs on the free plan.`)
  })

  it('names every plan with a problem, and asks a reverse trial for its plan\'s own product alone', () => {
    const catalog = { plans: { free: { name: 'Free', prices: { month: 0 } }, pro: { name: 'Pro', prices: { month: 900 }, gift: { months: [3] } }, team: { name: 'Team', prices: { month: 2900 }, gift: { months: [1] } }, max: { name: 'Max', prices: { month: 4900 }, trial: { count: 14, pass: true } } } } as unknown as Catalog
    const plans = { pro: planProduct, team: planProduct }
    expect(giftFinding(catalog, organization(plans))!.message).toBe('pro has no 3-month gift product; team has no 1-month gift product; max has no plan product, so a pass of it grants none of the plan — gifts of those plans may be refused, or grant their purchaser the plan, and a pass of a plan with no product runs on the free plan.')
    expect(giftFinding(catalog, organization({ ...plans, 'max': planProduct, 'pro-gift-3': purchase, 'team-gift-1': purchase }))).toMatchObject({ status: 'pass' })
  })

  it('says nothing for a catalog that offers no plan as a gift and runs no reverse trial', () => {
    const catalog = { plans: { free: { name: 'Free', prices: { month: 0 } }, pro: { name: 'Pro', prices: { month: 900 } } } } as unknown as Catalog
    expect(giftFinding(catalog, organization({}))).toBeUndefined()
  })

  it('checks a reverse trial\'s plan for its own product in a catalog that offers no gift', () => {
    const catalog = { plans: { free: { name: 'Free', prices: { month: 0 } }, pro: { name: 'Pro', prices: { month: 900 }, trial: { count: 14, pass: true } } } } as unknown as Catalog
    expect(giftFinding(catalog, organization({}))).toMatchObject({ status: 'warn', message: expect.stringContaining('pro has no plan product') })
    expect(giftFinding(catalog, organization({ pro: planProduct }))).toMatchObject({ status: 'pass' })
  })

  it('no longer checks a pack\'s gift twin or a plan\'s pass product', () => {
    const catalog = { ...giftCatalog, packs: { credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 } } } } as unknown as Catalog
    const ids = collectBillingFindings(catalog, organization({ 'pro-gift-3': purchase, 'pro-gift-12': purchase }), { tokenPresent: true }).map(entry => entry.id as string)
    expect(ids).not.toContain('billing-gift-twins')
    expect(ids).not.toContain('billing-pass-products')
  })
})

describe('doctor\'s production catalog check', () => {
  beforeEach(() => {
    mkdirSync(join(root, 'backend'))
    writeFileSync(join(root, 'backend/billing.catalog.ts'), 'export default { plans: { pro: { name: \'Pro\', prices: { month: 900, year: 9000 } } }, meters: { credits: { eventName: \'credits\', property: \'amount\' } } }\n')
  })

  it('names each price and meter production has no id for: a warning while it bills elsewhere, a failure once it bills in production', async () => {
    writeFileSync(join(root, 'backend/billing.generated.ts'), 'export const catalog = { production: { products: { pro: \'prod_month\' }, meters: {} } }\n')
    const [sandbox] = await productionCatalogFindings(root, 'sandbox')
    expect(sandbox).toMatchObject({ id: 'billing-catalog-production', status: 'warn', message: 'The catalog has no production id for pro:year, meter credits: once production bills in the production environment, their checkout is refused.' })
    const [live] = await productionCatalogFindings(root, 'production')
    expect(live).toMatchObject({ status: 'fail', message: 'The catalog has no production id for pro:year, meter credits: production refuses their checkout.', fixHint: expect.stringContaining('billing sync --prod') })
  })

  it('passes once every price and meter has its production id', async () => {
    writeFileSync(join(root, 'backend/billing.generated.ts'), 'export const catalog = { production: { products: { \'pro\': \'prod_month\', \'pro:year\': \'prod_year\' }, meters: { credits: \'meter_1\' } } }\n')
    expect(await productionCatalogFindings(root, 'production')).toEqual([expect.objectContaining({ status: 'pass' })])
  })

  it('says nothing of an id map that does not load, which billing sync reports, nor without a catalog', async () => {
    writeFileSync(join(root, 'backend/billing.generated.ts'), '<<<<<<< HEAD\nexport const catalog = {}\n')
    expect(await productionCatalogFindings(root, 'production')).toEqual([])
    rmSync(join(root, 'backend/billing.catalog.ts'))
    expect(await productionCatalogFindings(root, 'production')).toEqual([])
  })
})

describe('doctor\'s failed billing effects', () => {
  const effect = (kind: string, errorCode?: string) => ({ effectId: 'order:ord_secret', kind, entityId: 'user_secret', orderId: 'ord_secret', data: { email: 'ada@resend.dev' }, status: 'failed', ...(errorCode ? { errorCode } : {}) })
  const answers: string[] = []
  /** A deployment whose outbox holds these failed effects: the doctor's own query runs over them. */
  function outbox(rows: Array<ReturnType<typeof effect>>) {
    answers.length = 0
    const read = { withIndex: (_name: string, range: (q: unknown) => unknown) => {
      const eq = vi.fn()
      range({ eq })
      expect(eq).toHaveBeenCalledWith('status', 'failed')
      return { take: async (count: number) => rows.slice(0, count) }
    } }
    vi.mocked(runConvex).mockImplementation((async (_root: string, args: string[]) => {
      const query = args[args.indexOf('--inline-query') + 1]!
      const run = new Function('ctx', `return (async () => { ${query} })()`) as (ctx: unknown) => Promise<unknown>
      answers.push(JSON.stringify(await run({ db: { query: (table: string) => table === 'billingEffects' ? read : undefined } })))
      return { stdout: answers.at(-1)!, stderr: '' }
    }) as never)
  }

  it('lists each kind with its error code and how many on dev, and names nobody', async () => {
    outbox([effect('order.paid', 'unavailable/provider_refused'), effect('gift.paid'), effect('order.paid', 'unavailable/provider_refused')])
    const [found] = await failedEffectFindings(root, { prod: false })
    expect(found).toMatchObject({ id: 'billing-effects', status: 'warn', message: expect.stringContaining('3 billing effects ran out of tries: 2 order.paid (unavailable/provider_refused), 1 gift.paid (unexpected).') })
    expect(found!.fixHint).toMatch(/^Fix the cause first: .*npx convex logs\).*Then run npx nuxt-backend doctor --fix, /)
    expect(found!.fixHint).not.toContain('delete')
    expect(JSON.stringify([found, answers])).not.toMatch(/secret|resend\.dev/)
  })

  it('counts them alone on production: no kind or code leaves the deployment', async () => {
    outbox([effect('order.paid', 'unavailable/provider_refused')])
    const [found] = await failedEffectFindings(root, { prod: true })
    expect(answers).toEqual(['{"count":1}'])
    expect(found!.message).toMatch(/^1 billing effect ran out of tries\. /)
    expect(found!.fixHint).toMatch(/npx convex logs --prod\).*npx nuxt-backend doctor --fix --prod, /)
    expect(vi.mocked(runConvex).mock.lastCall![1]).toContain('--prod')
  })

  it('says "or more" past what it reads, passes with none, and says nothing when the deployment cannot be read', async () => {
    outbox(Array.from({ length: 1200 }, () => effect('order.paid')))
    expect((await failedEffectFindings(root, { prod: true }))[0]!.message).toMatch(/^1,000 or more billing effects/)
    outbox([])
    expect((await failedEffectFindings(root, { prod: false }))[0]).toMatchObject({ id: 'billing-effects', status: 'pass' })
    vi.mocked(runConvex).mockResolvedValue({ stdout: '{}', stderr: '' } as never)
    expect(await failedEffectFindings(root, { prod: false })).toEqual([])
    vi.mocked(runConvex).mockRejectedValue(new Error('offline'))
    expect(await failedEffectFindings(root, { prod: false })).toEqual([])
  })
})

describe('the billing deliveries nothing could read', () => {
  const root = '/app'
  const row = (index: number, objects = `order.paid ord_${index}`) => ({ deliveryId: `wh_${index}`, objects, receivedAt: Date.UTC(2026, 11, 20, 12) - index })
  const log = (rows: unknown) => vi.mocked(runConvex).mockResolvedValue({ stdout: JSON.stringify(rows), stderr: '' } as never)

  it('counts them, dates the last, names each object once and says how to have it sent again', async () => {
    log([row(1, 'subscription.updated sub_9'), row(2, 'subscription.updated sub_9, order.paid ord_2')])
    const [found] = await unreadableDeliveryFindings(root, { prod: false })
    expect(found).toMatchObject({ id: 'billing-unreadable', status: 'warn', message: expect.stringContaining('2 billing deliveries of the last 30 days could not be read, the last on 2026-12-20: subscription.updated sub_9, order.paid ord_2. ') })
    expect(found!.fixHint).toMatch(/^Send each one again from the webhook log .*npx nuxt-backend billing resync; an order/)
    const args = vi.mocked(runConvex).mock.lastCall![1]
    expect(args.slice(0, -1)).toEqual(['run', '--component', 'backend', 'pipeline:unreadableDeliveries'])
    const { since, limit } = JSON.parse(args.at(-1)!) as { since: number, limit: number }
    expect(limit).toBe(200)
    expect(Date.now() - since).toBeGreaterThanOrEqual(30 * 24 * 60 * 60 * 1000)
  })

  it('names ten objects at most, says "or more" at the most it reads, and asks production', async () => {
    log(Array.from({ length: 200 }, (_, index) => row(index)))
    const [found] = await unreadableDeliveryFindings(root, { prod: true })
    expect(found!.message).toMatch(/^200 or more billing deliveries .*order\.paid ord_9 and 190 more\. /)
    expect(found!.fixHint).toContain('npx nuxt-backend billing resync --prod --yes;')
    expect(vi.mocked(runConvex).mock.lastCall![1]).toContain('--prod')
  })

  it('passes with none, and says nothing when the deployment cannot be read or has no such function', async () => {
    log([])
    expect((await unreadableDeliveryFindings(root, { prod: false }))[0]).toMatchObject({ id: 'billing-unreadable', status: 'pass' })
    log({})
    expect(await unreadableDeliveryFindings(root, { prod: false })).toEqual([])
    vi.mocked(runConvex).mockRejectedValue(new Error('Could not find function for pipeline:unreadableDeliveries'))
    expect(await unreadableDeliveryFindings(root, { prod: false })).toEqual([])
  })
})
