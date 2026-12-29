import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyProviderChanges, billingEndpointFindings, planEndpointChanges, planSettingChanges } from '../../src/cli/billing/settings'
import { polarProvider } from '../../src/cli/billing/provider'
import { PROVIDER_EMAILS, type ProviderAccount, type ProviderEmail } from '../../src/convex/billing/providers/objects'
import { Interrupted } from '../../src/cli/failure'
import { changeConfirmation, fixProviderSettings, syncEmailOnFix } from '../../src/cli/provider-fix'
import { BILLING_WEBHOOK_PROVISION_EVENTS, type Catalog } from '#hub/catalog'
import type { EmailSyncReport } from '../../src/convex/email/sync'
import type { InboundSyncReport } from '../../src/convex/email/inbound/index'

// `doctor --fix` at the providers: what it recommends turning on (never
// off, never seat settings), that an endpoint comes back on only once its
// route answers the probe, and that nothing is applied unconfirmed.

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const TRIAL_CATALOG = { plans: { pro: { name: 'Pro', price: { month: 900 }, trial: { days: 14 } } } } as unknown as Catalog
const NO_TRIAL = { plans: { pro: { name: 'Pro', price: { month: 900 } } } } as unknown as Catalog

/** An account with every email and protection on, but what `overrides` says. */
function account({ oneTrialPerCustomer = true, emails = {} }: { oneTrialPerCustomer?: boolean, emails?: Partial<Record<ProviderEmail, boolean>> } = {}): ProviderAccount {
  return { id: 'org_1', currency: 'usd', settings: { oneTrialPerCustomer, emails: { ...Object.fromEntries(PROVIDER_EMAILS.map(name => [name, true])), ...emails } } }
}

describe('planSettingChanges', () => {
  it('turns on trial abuse prevention and the trial reminder only when a plan has a trial', () => {
    const off = account({ oneTrialPerCustomer: false, emails: { trialReminder: false } })
    expect(planSettingChanges(TRIAL_CATALOG, off).map(change => change.key)).toEqual(['trial-abuse', 'trial-reminders'])
    expect(planSettingChanges(NO_TRIAL, off)).toEqual([])
  })

  it('turns the relied-on customer emails back on, and never asks to turn one off', () => {
    const changes = planSettingChanges(NO_TRIAL, account({ emails: { subscriptionPastDue: false } }))
    expect(changes).toEqual([{ key: 'customer-emails', finding: 'billing-customer-emails', description: 'Turn the provider\'s subscription past due customer email back on.' }])
    expect(planSettingChanges(TRIAL_CATALOG, account())).toEqual([])
  })
})

describe('the billing webhook endpoint', () => {
  const endpoint = { id: 'we_1', url: 'https://happy-otter-123.convex.site/billing/events', enabled: false, events: ['order.paid'] }

  it('comes back on only once its route answers the probe, and gets every event the package handles', () => {
    expect(planEndpointChanges(endpoint, { routeHealthy: false }).map(change => change.key)).toEqual(['webhook-events'])
    expect(planEndpointChanges(endpoint, { routeHealthy: true }).map(change => change.key)).toEqual(['webhook-enabled', 'webhook-events'])
    expect(planEndpointChanges({ ...endpoint, enabled: true, events: [...BILLING_WEBHOOK_PROVISION_EVENTS] }, { routeHealthy: true })).toEqual([])
  })

  it('reports a disabled endpoint and the events it misses', () => {
    const findings = billingEndpointFindings(endpoint, endpoint.url)
    expect(findings.map(entry => [entry.id, entry.status])).toEqual([['billing-webhook-enabled', 'warn'], ['billing-webhook-events', 'warn']])
    expect(billingEndpointFindings(null, endpoint.url)).toEqual([])
  })
})

describe('applyProviderChanges', () => {
  /** The organization as Polar holds it: settings the package never changes beside the ones it turns on. */
  const held = {
    id: 'org_1',
    slug: 'acme',
    subscription_settings: { allow_multiple_subscriptions: false, proration_behavior: 'invoice', benefit_revocation_grace_period: 0, prevent_trial_abuse: false },
    customer_email_settings: { subscription_past_due: false, subscription_paused: false, subscription_trial_conversion_reminder: true },
  }

  it('sends the settings objects whole, with only the recommended switches turned on', async () => {
    const sent: Array<{ method: string, url: string, body: unknown }> = []
    vi.stubGlobal('fetch', async (input: Request | string, init?: RequestInit) => {
      const request = new Request(input, init)
      if (request.method === 'GET') return Response.json({ items: [held], pagination: { max_page: 1 } })
      sent.push({ method: request.method, url: request.url, body: JSON.parse(await request.text() || 'null') })
      return Response.json({ detail: 'stub' }, { status: 500 })
    })
    const before = account({ oneTrialPerCustomer: false, emails: { subscriptionPastDue: false } })
    await expect(applyProviderChanges(polarProvider({ provider: 'polar', accessToken: 'polar_oat_test', environment: 'sandbox' }), null, planSettingChanges(TRIAL_CATALOG, before))).rejects.toMatchObject({ statusCode: 500 })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ method: 'PATCH', url: 'https://sandbox-api.polar.sh/v1/organizations/org_1' })
    const body = sent[0]!.body as { subscription_settings: Record<string, unknown>, customer_email_settings: Record<string, unknown> }
    expect(body.subscription_settings).toEqual({ ...held.subscription_settings, prevent_trial_abuse: true })
    expect(body.customer_email_settings).toMatchObject({ subscription_past_due: true, subscription_paused: false })
  })

  it('turns an endpoint on only when asked, and keeps one off that only gains events', async () => {
    const update = vi.fn(async () => {})
    const ensure = vi.fn(async () => ({ id: 'we_2', secret: null }))
    const endpoint = { id: 'we_1', url: 'https://happy-otter-123.convex.site/billing/events', enabled: false, events: ['order.paid', 'benefit.created'] }
    const change = (key: 'webhook-enabled' | 'webhook-events') => ({ key, finding: `billing-${key}` as const, description: 'x' })
    const webhooks = { find: async () => ({ ...endpoint, secret: null }), ensure, update }
    await applyProviderChanges({ webhooks }, endpoint, [change('webhook-events')])
    await applyProviderChanges({ webhooks }, endpoint, [change('webhook-enabled')])
    expect(update.mock.calls).toEqual([
      [endpoint.id, { events: [...new Set([...endpoint.events, ...BILLING_WEBHOOK_PROVISION_EVENTS])] }],
      [endpoint.id, { enabled: true }],
    ])
    expect(ensure).not.toHaveBeenCalled()
  })

  const read = { id: 'we_1', url: 'https://happy-otter-123.convex.site/billing/events', enabled: false, events: ['order.paid'] }
  it.each([
    ['deleted', []],
    ['given another URL', [{ ...read, url: 'https://moved.example/billing/events' }]],
    ['deleted and made anew by somebody else', [{ ...read, id: 'we_2' }]],
    ['deleted right after it was read again', [read]],
  ])('creates no endpoint, and says so, when the one confirmed was %s meanwhile', async (_case, listed) => {
    const sent: string[] = []
    vi.stubGlobal('fetch', async (input: Request | string, init?: RequestInit) => {
      const request = new Request(input, init)
      sent.push(`${request.method} ${new URL(request.url).pathname}`)
      if (request.method === 'GET') return Response.json({ items: listed, pagination: { max_page: 1 } })
      return request.method === 'POST' ? Response.json({ id: 'we_new', secret: 'made-up' }) : Response.json({ detail: 'Not found' }, { status: 404 })
    })
    const changes = planEndpointChanges(read, { routeHealthy: true })
    const provider = polarProvider({ provider: 'polar', accessToken: 'polar_oat_test', environment: 'sandbox' })
    await expect(applyProviderChanges(provider, read, changes)).rejects.toThrow(`the webhook endpoint at ${read.url} is gone`)
    expect(sent.filter(request => request.startsWith('POST'))).toEqual([])
    // Only the one read again is written to, and the provider holds it no more.
    expect(sent.filter(request => request.startsWith('PATCH'))).toEqual(listed[0] === read ? ['PATCH /v1/webhooks/endpoints/we_1'] : [])
  })
})

describe('fixProviderSettings', () => {
  /** What the switch's own read answers: the webhook off, and nothing else read, so nothing logged. */
  const disabled = { key: 'full', log: [], webhook: { url: 'https://happy-otter-123.convex.site/email/events', action: 'exists', missingEvents: [], enabled: false }, flows: { declared: ['welcome'], unsynced: ['welcome'] } } as unknown as EmailSyncReport

  it('turns the email webhook back on once its route answers the probe and the change is confirmed', async () => {
    const asked: unknown[] = []
    const emailSync = vi.fn(async (_root: string, options?: { dryRun?: boolean }) => {
      asked.push(options)
      return options?.dryRun ? disabled : { ...disabled, webhook: { ...disabled.webhook, enabled: true, changed: 'enabled' as const } }
    })
    const lines: string[] = []
    const report = await fixProviderSettings('/nowhere', { prod: false, confirm: async () => true, print: line => lines.push(line), billing: false }, { probe: async () => ({ state: 'mounted' }), emailSync })
    // The read and the change are both the webhook's alone: no topic, segment or flow is made here.
    expect(asked).toEqual([{ prod: false, dryRun: true, enableWebhook: true }, { prod: false, enableWebhook: true }])
    expect(report).toEqual({ applied: ['email-webhook-enabled'], skipped: [], reenabled: ['email'], failed: [] })
    expect(lines.join('\n')).toContain('replay')
  })

  it('names what an older backend\'s sync would make with the switch, which its read logs', async () => {
    // A backend from before enableWebhook changed the switch alone runs the whole sync with it.
    const older = { ...disabled, log: [{ action: 'exists', kind: 'segment', key: 'accounts' }, { action: 'would-create', kind: 'topic', key: 'tips' }], webhook: { ...disabled.webhook, action: 'would-update', missingEvents: ['email.clicked'] } } as unknown as EmailSyncReport
    const asked: string[] = []
    await fixProviderSettings('/nowhere', { prod: false, confirm: async (change) => {
      asked.push(change.description)
      return false
    }, print: () => {}, billing: false }, { probe: async () => ({ state: 'mounted' }), emailSync: vi.fn(async () => older) })
    expect(asked).toEqual([`Turn the email webhook ${disabled.webhook.url} back on: its route answers the probe now. The deployment runs an older backend, whose sync makes the rest with it: create the topic tips, give the webhook email.clicked, configure the flow welcome.`])
    // The switch's own read logs nothing: the question is the switch's alone, whatever the flows.
    asked.length = 0
    await fixProviderSettings('/nowhere', { prod: false, confirm: async (change) => {
      asked.push(change.description)
      return false
    }, print: () => {}, billing: false }, { probe: async () => ({ state: 'mounted' }), emailSync: vi.fn(async () => disabled) })
    expect(asked).toEqual([`Turn the email webhook ${disabled.webhook.url} back on: its route answers the probe now.`])
  })

  it('leaves the webhook off while its route fails the probe, or when nobody confirms', async () => {
    const emailSync = vi.fn(async () => disabled)
    const failing = await fixProviderSettings('/nowhere', { prod: false, confirm: async () => true, print: () => {}, billing: false }, { probe: async () => ({ state: 'missing', status: 404 }), emailSync })
    expect(failing.applied).toEqual([])
    const unconfirmed = await fixProviderSettings('/nowhere', { prod: false, confirm: async () => false, print: () => {}, billing: false }, { probe: async () => ({ state: 'mounted' }), emailSync })
    expect(unconfirmed).toEqual({ applied: [], skipped: ['email-webhook-enabled'], reenabled: [], failed: [] })
    expect(emailSync).toHaveBeenCalledTimes(2)
  })

  it('counts a webhook the sync did not turn back on as failed, never as applied', async () => {
    const lines: string[] = []
    const report = await fixProviderSettings('/nowhere', { prod: false, confirm: async () => true, print: line => lines.push(line), billing: false }, {
      probe: async () => ({ state: 'mounted' }),
      emailSync: async (_root, options) => options?.dryRun ? disabled : { ...disabled, webhook: { ...disabled.webhook, action: 'missing' } },
    })
    expect(report).toEqual({ applied: [], skipped: [], reenabled: [], failed: ['email'] })
    expect(lines.join('\n')).toContain('was not turned back on')
  })

  it('ends at Ctrl-C, and asks nothing more', async () => {
    const confirm = vi.fn(async () => {
      throw new Interrupted()
    })
    await expect(fixProviderSettings('/nowhere', { prod: false, confirm, print: () => {}, billing: false }, { probe: async () => ({ state: 'mounted' }), emailSync: async () => disabled })).rejects.toBeInstanceOf(Interrupted)
    expect(confirm).toHaveBeenCalledOnce()
  })
})

describe('changeConfirmation', () => {
  it('applies with --yes, asks at a terminal, and only lists the change elsewhere', async () => {
    const change = { description: 'Turn on trial abuse prevention.' }
    const ask = vi.fn(async () => 'y')
    const lines: string[] = []
    expect(await changeConfirmation({ yes: true, interactive: false, ask, print: () => {} })(change)).toBe(true)
    expect(await changeConfirmation({ yes: false, interactive: true, ask, print: () => {} })(change)).toBe(true)
    expect(await changeConfirmation({ yes: false, interactive: false, ask, print: line => lines.push(line) })(change)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(lines[0]).toContain('--yes')
  })
})

describe('syncEmailOnFix', () => {
  const hook = { url: 'https://happy-otter-123.convex.site/email/events', action: 'exists', missingEvents: [], enabled: true }
  const synced = { dryRun: true, key: 'full', log: [{ action: 'exists', kind: 'topic', key: 'product' }], webhook: hook, senders: [], region: { expected: null, actual: null }, topics: 1, postalAddress: true, flows: { declared: [], unsynced: [] } } as unknown as EmailSyncReport
  const pending = { ...synced, log: [{ action: 'would-create', kind: 'topic', key: 'product' }], webhook: { ...hook, action: 'would-update', missingEvents: ['email.clicked'] } } as unknown as EmailSyncReport
  /** The support inbox's dry run when the provider has it all. */
  const inboxInPlace: InboundSyncReport = { support: 'support@panels.example', inbox: 'found', domain: { name: 'panels.example', status: 'verified', receiving: true }, webhook: { state: 'ok', id: 'wh_1', added: [] }, todo: [] }

  /** `plan` and `inbound` are the two dry runs' answers; `inbound` defaults to a deployment with no email:syncInbound. */
  function run({ plan, inbound = null, applied = 0, confirm = async () => true, prod = false }: { plan: EmailSyncReport | null | Error, inbound?: InboundSyncReport | null | Error, applied?: number, confirm?: (change: { description: string }) => Promise<boolean>, prod?: boolean }) {
    for (const name of ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT']) vi.stubEnv(name, undefined)
    const deps = {
      plan: vi.fn(async () => {
        if (plan instanceof Error) throw plan
        return plan
      }),
      planInbound: vi.fn(async () => {
        if (inbound instanceof Error) throw inbound
        return inbound
      }),
      apply: vi.fn(async () => ({ data: null as never, errors: Array.from({ length: applied }, () => ({ code: 'failed', message: 'not stored' })) })),
    }
    const lines: string[] = []
    const asked: string[] = []
    const outcome = syncEmailOnFix('/nowhere', { prod, confirm: async (change) => {
      asked.push(change.description)
      return confirm(change)
    }, print: line => lines.push(line) }, deps)
    return { deps, lines, asked, outcome }
  }

  it('plans as a dry run, and syncs only once the change is confirmed', async () => {
    const yes = run({ plan: pending })
    expect(await yes.outcome).toBe('applied')
    expect(yes.deps.plan).toHaveBeenCalledWith('/nowhere', { prod: false, dryRun: true })
    expect(yes.deps.apply).toHaveBeenCalledWith('/nowhere', { prod: false }, expect.any(Function))
    expect(yes.asked).toEqual(['Sync the dev email provider account: create the topic product, give the webhook email.clicked.'])
    const no = run({ plan: pending, confirm: async () => false })
    expect(await no.outcome).toBe('declined')
    expect(no.deps.apply).not.toHaveBeenCalled()
  })

  it('names production\'s account under --prod, and never syncs it unconfirmed', async () => {
    // What changeConfirmation answers without a terminal or --yes.
    const unattended = changeConfirmation({ yes: false, interactive: false, ask: async () => 'y', print: () => {} })
    const prod = run({ plan: pending, prod: true, confirm: unattended })
    expect(await prod.outcome).toBe('declined')
    expect(prod.asked[0]).toMatch(/^Sync production's email provider account: /)
    expect(prod.deps.apply).not.toHaveBeenCalled()
  })

  it('asks nothing when the provider already has what the code declares, the support inbox included', async () => {
    const unchanged = run({ plan: synced })
    expect(await unchanged.outcome).toBe('unchanged')
    expect(unchanged.asked).toEqual([])
    expect(unchanged.deps.apply).not.toHaveBeenCalled()
    const inboxToo = run({ plan: synced, inbound: inboxInPlace })
    expect(await inboxToo.outcome).toBe('unchanged')
    expect(inboxToo.deps.planInbound).toHaveBeenCalledWith('/nowhere', { prod: false, dryRun: true })
  })

  it('syncs when the provider has it all but the deployment lacks its ids, or still runs a flow the code dropped', async () => {
    // A new deployment on an account that has the topics: found by name, their ids not stored yet.
    const ids = run({ plan: { ...synced, ids: [{ kind: 'topic', key: 'product' }] } as EmailSyncReport })
    expect(await ids.outcome).toBe('applied')
    expect(ids.asked).toEqual(['Sync the dev email provider account: store the provider\'s id for the topic product on the deployment.'])
    const retired = run({ plan: { ...synced, flows: { declared: ['welcome'], unsynced: [], retired: ['winBack'] } } as EmailSyncReport })
    expect(await retired.outcome).toBe('applied')
    expect(retired.asked).toEqual(['Sync the dev email provider account: stop the flow winBack, which `email.lifecycle` no longer declares.'])
  })

  it('plans the support inbox too, and syncs when only it would change', async () => {
    const inbox = run({ plan: synced, inbound: { ...inboxInPlace, inbox: 'would-create', webhook: { state: 'would-update', id: 'wh_1', added: ['inbox.email.received'] } } })
    expect(await inbox.outcome).toBe('applied')
    expect(inbox.asked).toEqual(['Sync the dev email provider account: create the support inbox support@panels.example, give the webhook inbox.email.received.'])
    expect(inbox.lines).toContain('  would-create  inbox     support@panels.example')
    expect(inbox.deps.apply).toHaveBeenCalledWith('/nowhere', { prod: false }, expect.any(Function))

    // A deployment whose inbound sync predates its dry run: the whole sync is asked about, as email sync runs it.
    const older = run({ plan: synced, inbound: new Error('convex run exited with code 1: Object contains extra field `dryRun`') })
    expect(await older.outcome).toBe('applied')
    expect(older.asked[0]).toContain('sync the support inbox, which the deployment could not plan (convex run exited with code 1')
  })

  it('names every effect of a new webhook: its secret stored on the deployment, and the support inbox\'s events', async () => {
    const fresh = run({ plan: { ...synced, webhook: { ...hook, action: 'would-create', missingEvents: [] } } as unknown as EmailSyncReport, inbound: { ...inboxInPlace, webhook: { state: 'missing', id: null, added: [] } } })
    expect(await fresh.outcome).toBe('applied')
    expect(fresh.asked).toEqual([`Sync the dev email provider account: create the webhook ${hook.url} and store its signing secret on the deployment as EMAIL_WEBHOOK_SECRET, give the new webhook the support inbox's events.`])
  })

  it('syncs when the provider has it all but the deployment lacks the webhook\'s signing secret', async () => {
    const lacking = run({ plan: { ...synced, webhook: { ...hook, changed: 'would-read-secret' } } as unknown as EmailSyncReport })
    expect(await lacking.outcome).toBe('applied')
    expect(lacking.asked).toEqual(['Sync the dev email provider account: store the webhook\'s signing secret on the deployment as EMAIL_WEBHOOK_SECRET.'])
  })

  it('fails on a sync that exits nonzero, or a dry run that fails, and skips a deployment that cannot sync', async () => {
    expect(await run({ plan: pending, applied: 1 }).outcome).toBe('failed')
    expect(await run({ plan: new Error('provider down') }).outcome).toBe('failed')
    const skipped = run({ plan: null })
    expect(await skipped.outcome).toBe('skipped')
    expect(await run({ plan: { ...pending, key: 'missing' } as EmailSyncReport }).outcome).toBe('skipped')
    expect(skipped.deps.apply).not.toHaveBeenCalled()
  })
})
