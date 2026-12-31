import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Catalog } from '#hub/catalog'
import { syncBillingCatalog } from '../../src/cli/billing'
import { syncAdapterCatalog } from '../../src/cli/billing/adapter-sync'
import { loadCatalog } from '../../src/cli/billing/doctor'
import { STARTER_CATALOG_NAMES, STARTER_CATALOGS, type StarterCatalogName } from '../../src/cli/billing/starter-catalogs'
import type { BillingProvider } from '../../src/convex/billing/providers/provider'
import { polarWire } from '../fixtures/polar-wire'

// The first catalogs `init --catalog` and `add billing --catalog` write: each
// is a file that compiles, and that `billing sync` takes as it is anywhere.

const repo = resolve(import.meta.dirname, '../..')
let dir: string
let catalogs: Record<StarterCatalogName, Catalog>
const fileOf = (name: StarterCatalogName) => join(dir, name, 'backend/billing.catalog.ts')

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'starter-catalogs-'))
  mkdirSync(join(dir, 'node_modules'))
  symlinkSync(repo, join(dir, 'node_modules/nuxt-backend'), 'junction')
  for (const name of STARTER_CATALOG_NAMES) {
    mkdirSync(join(dir, name, 'backend'), { recursive: true })
    writeFileSync(fileOf(name), STARTER_CATALOGS[name].text)
  }
  catalogs = Object.fromEntries(await Promise.all(STARTER_CATALOG_NAMES.map(async name => [name, (await loadCatalog(join(dir, name)))!.catalog]))) as typeof catalogs
})
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

it('compile as an app\'s own file, strictly', () => {
  const program = ts.createProgram(STARTER_CATALOG_NAMES.map(fileOf), {
    strict: true, noEmit: true, skipLibCheck: true, types: [], target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: { 'nuxt-backend/billing': [join(repo, 'src/convex/entries/billing.ts')] },
  })
  const diagnostics = STARTER_CATALOG_NAMES.flatMap(name => [...program.getSyntacticDiagnostics(program.getSourceFile(fileOf(name))), ...program.getSemanticDiagnostics(program.getSourceFile(fileOf(name)))])
  expect(diagnostics.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'))).toEqual([])
}, 60_000)

describe.each(STARTER_CATALOG_NAMES)('%s', (name) => {
  it('starts everyone on a free plan, and explains itself', () => {
    const plans = Object.values(catalogs[name].plans!)
    expect(plans.filter(plan => (plan.prices as { month?: number }).month === 0).map(plan => plan.name)).toEqual(['Free'])
    for (const plan of plans) expect(plan.description).toMatch(/\.$/)
    expect(STARTER_CATALOGS[name].text).toContain('https://nuxt-backend.dev/docs/build/billing/catalog')
  })

  it('is taken by Polar\'s sync as it is', async () => {
    const wire = polarWire()
    const empty = { ok: true, value: { result: { items: [], pagination: { maxPage: 1 } } } }
    for (const list of [wire.metersList, wire.benefitsList, wire.customFieldsList, wire.productsList, wire.checkoutLinksList]) list.mockResolvedValue(empty)
    wire.organizationsListOrganizations.mockResolvedValue({ ok: true, value: { result: { items: [{ defaultPresentmentCurrency: 'eur' }], pagination: { maxPage: 1 } } } })
    vi.stubGlobal('fetch', wire.fetch)
    const { log } = await syncBillingCatalog(catalogs[name], { rootDir: dir, provider: 'polar', environment: 'sandbox', accessToken: 'tok', dryRun: true, adopt: {} })
    // Priced in the organization's own currency, whichever that is.
    expect(log.filter(({ action, kind }) => action !== 'would-create' && kind !== 'currency')).toEqual([])
    expect(log.filter(({ kind }) => kind === 'product').map(({ key }) => key)).toContain('free')
  })

  it.each(['stripe', 'dodo', 'creem'] as const)('is taken by the sync of %s as it is', async (provider) => {
    const client = { catalog: { list: async () => [] }, webhooks: { find: async () => null } } as unknown as BillingProvider
    const { log } = await syncAdapterCatalog(catalogs[name], { rootDir: dir, provider, environment: 'sandbox', accessToken: 'test_key', dryRun: true, adopt: {} }, client)
    expect(new Set(log.filter(({ kind }) => kind === 'product').map(({ action }) => action))).toEqual(new Set(['would-create']))
  })
})

describe('what each sells', () => {
  it('a subscription: a limit and a feature, and no credits', () => {
    const { plans, packs, meters, quotas, features } = catalogs.subscription
    expect(plans).toMatchObject({ free: { quotas: { projects: 3 } }, pro: { prices: { month: 900, year: 9000 }, quotas: { projects: 'unlimited' }, trial: { interval: 'day', count: 14 } } })
    expect([packs, meters]).toEqual([undefined, undefined])
    expect([Object.keys(quotas!), Object.keys(features!)]).toEqual([['projects'], ['export']])
  })

  it('AI for credits: some once, more each month, and a pack that costs more per credit than the plan', () => {
    const { plans, packs } = catalogs['ai-credits']
    expect(plans).toMatchObject({ free: { credits: { units: 20, once: true } }, pro: { credits: { units: 1000 }, meterCycle: 'month' } })
    const perCredit = { plan: (plans!.pro!.prices as { month: number }).month / 1000, pack: packs!.credits500!.price as number / 500 }
    expect(perCredit.pack).toBeGreaterThan(perCredit.plan)
  })

  it('access for life: Pro for one payment, above two years of it, with no credits to give forever', () => {
    const { plans, packs, meters } = catalogs.lifetime
    expect(packs).toEqual({ lifetime: { name: 'Pro for life', description: 'Pay once and keep it.', price: 24900, plan: 'pro' } })
    expect(packs!.lifetime!.price).toBeGreaterThan(2 * (plans!.pro!.prices as { year: number }).year)
    expect([meters, plans!.pro!.credits]).toEqual([undefined, undefined])
  })

  it('a team: one price per workspace, whose limits count what a team makes', () => {
    const { plans, packs, meters } = catalogs.team
    expect(Object.values(plans!).map(plan => plan.quotas!.projects)).toEqual([1, 20, 'unlimited'])
    expect([packs, meters]).toEqual([undefined, undefined])
  })

  it('a service with an API: no plan to pay for, and packs whose credits cost less the more there are', () => {
    const { plans, packs } = catalogs.api
    expect(plans).toEqual({ free: { name: 'Free', description: 'For building and testing.', prices: { month: 0 }, credits: { meter: 'credits', units: 1000, once: true } } })
    const perThousand = Object.values(packs!).map(({ price, credits }) => (price as number) / credits!.units * 1000)
    expect(perThousand).toEqual([100, 90, 80])
  })
})
