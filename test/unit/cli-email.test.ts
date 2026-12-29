import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inboundSyncLines, runEmailSyncCommand, runInboundSync } from '../../src/cli/email'
import { runConvex } from '#hub/convex-cli'
import type { EmailSyncReport } from '../../src/convex/email/sync'
import type { InboundSyncReport } from '../../src/convex/email/inbound/index'
import { ended } from '../helpers/cli-outcome'

// `nuxt-backend email sync` runs the deployment's email sync, then its
// support inbox's (`backend:syncInbound`), and folds that report into its log
// and its JSON. An app that does not re-export the inbound sync is told so in
// one line, and the rest of the sync stands.

/** A sync function's path, on either layout: `backend:syncEmail`, or `email:syncEmail` in an app scaffolded by 0.6. */
const SYNC = vi.hoisted(() => /^(?:backend|email):sync(?:Email|Inbound)$/)
const deployment = vi.hoisted(() => ({ functions: {} as Record<string, unknown> }))
vi.mock('#hub/convex-cli', () => ({
  runConvex: vi.fn(async (_rootDir: string, args: string[]) => {
    if (args[0] === 'env' && args[1] === 'set') return { stdout: '', stderr: '' }
    const name = args.find(arg => SYNC.test(arg))!
    if (!(name in deployment.functions)) throw new Error(`Could not find function for '${name}'`)
    return { stdout: JSON.stringify(deployment.functions[name]), stderr: '' }
  }),
}))

const REPORT: EmailSyncReport = {
  dryRun: false,
  key: 'full',
  log: [{ action: 'exists', kind: 'topic', key: 'news', id: 'top_1' }],
  webhook: { url: 'https://happy-otter-123.convex.site/email/events', action: 'exists', missingEvents: [] },
  senders: [],
  region: { expected: null, actual: null },
  topics: 1,
  postalAddress: true,
  flows: { declared: [], unsynced: [] },
}
const INBOUND: InboundSyncReport = {
  support: 'support@panels.example',
  inbox: 'created',
  domain: { name: 'panels.example', status: 'verified', receiving: false },
  webhook: { state: 'updated', id: 'wh_1', added: ['inbox.email.received'] },
  todo: ['Turn on receiving for panels.example at the email provider, and publish its MX record with the lowest number.'],
}

let rootDir: string
let printed: string[]
const print = (line: string) => void printed.push(line)

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'cli-email-'))
  writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\n')
  for (const name of ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT']) vi.stubEnv(name, undefined)
  deployment.functions = { 'backend:syncEmail': REPORT, 'backend:syncInbound': INBOUND }
  vi.mocked(runConvex).mockClear()
  printed = []
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe('email sync', () => {
  it('runs the support inbox\'s sync after the rest, and folds its report into the log and the JSON', async () => {
    const { exitCode, data: output } = await ended(runEmailSyncCommand(rootDir, {}, print))
    expect(exitCode).toBe(0)
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args.find(arg => SYNC.test(arg)))).toEqual(['backend:syncEmail', 'backend:syncInbound'])
    // The sync paces itself to the provider's rate limit: it gets minutes, not the CLI's default 30 seconds.
    expect(vi.mocked(runConvex).mock.calls[0]![2]).toEqual({ timeout: 300_000 })
    expect(printed).toEqual(expect.arrayContaining([
      '  created       inbox     support@panels.example',
      '  ·             domain    panels.example: verified, receiving off',
      '  updated       webhook   inbound events — added inbox.email.received',
      `  todo          inbound   ${INBOUND.todo[0]}`,
    ]))
    expect(output?.inbound).toEqual(INBOUND)
    // The sync itself passes no argument, which a backend from before the inbound dry run takes too.
    expect(vi.mocked(runConvex).mock.calls[1]![1].at(-1)).toBe('{}')
  })

  it('gives the inbound sync the URL --webhook named, and `off`, which leaves the webhook alone', async () => {
    const inboundArgs = () => JSON.parse(String(vi.mocked(runConvex).mock.calls.findLast(([, args]) => args.includes('backend:syncInbound'))![1].at(-1)))
    await runEmailSyncCommand(rootDir, { webhook: 'https://api.panels.example/email/events' }, print)
    expect(inboundArgs()).toEqual({ webhook: 'https://api.panels.example/email/events' })
    deployment.functions['backend:syncInbound'] = { ...INBOUND, webhook: { state: 'ok', id: null, added: [] } }
    await runEmailSyncCommand(rootDir, { webhook: 'off' }, print)
    expect(inboundArgs()).toEqual({ webhook: 'off' })
    expect(printed).toContain('  skipped       webhook   inbound events (--webhook off)')
  })

  it('stores the signing secret of a webhook that was there already, when the deployment lacks it, and never prints it', async () => {
    deployment.functions['backend:syncEmail'] = { ...REPORT, webhook: { ...REPORT.webhook, enabled: true, changed: 'secret-read', secret: 'whsec_existing' } }
    const { exitCode, data } = await ended(runEmailSyncCommand(rootDir, {}, print))
    expect(exitCode).toBe(0)
    expect(data?.webhook).toEqual({ url: REPORT.webhook.url, action: 'exists', secret: 'stored' })
    const set = vi.mocked(runConvex).mock.calls.find(([, args]) => args[1] === 'set')!
    expect(set[1]).toContain('EMAIL_WEBHOOK_SECRET')
    expect(set[2]).toMatchObject({ input: 'whsec_existing' })
    expect(`${printed.join('\n')}${JSON.stringify(data)}`).not.toContain('whsec_existing')

    deployment.functions['backend:syncEmail'] = { ...REPORT, dryRun: true, webhook: { ...REPORT.webhook, enabled: true, changed: 'would-read-secret' } }
    await runEmailSyncCommand(rootDir, { dryRun: true }, print)
    expect(printed.at(-2)).toBe('  would-store   webhook   its signing secret, which the deployment lacks')
  })

  it('asks the deployment for the support inbox\'s dry run when doctor --fix plans it', async () => {
    deployment.functions['backend:syncInbound'] = { ...INBOUND, inbox: 'would-create', webhook: { ...INBOUND.webhook, state: 'would-update' } }
    const planned = await runInboundSync(rootDir, { dryRun: true })
    expect(vi.mocked(runConvex).mock.calls.at(-1)![1].slice(-2)).toEqual(['backend:syncInbound', '{"dryRun":true}'])
    expect(inboundSyncLines(planned!)).toEqual(expect.arrayContaining(['  would-create  inbox     support@panels.example', '  would-update  webhook   inbound events — would add inbox.email.received']))
  })

  it('says in one line when the deployment has no backend:syncInbound, and carries on', async () => {
    delete deployment.functions['backend:syncInbound']
    const { exitCode, data: output } = await ended(runEmailSyncCommand(rootDir, {}, print))
    expect(exitCode).toBe(0)
    expect(printed.filter(line => line.includes('syncInbound'))).toHaveLength(1)
    expect(output).toMatchObject({ log: REPORT.log, inbound: null })
  })

  it('leaves the support inbox alone on a dry run', async () => {
    deployment.functions['backend:syncEmail'] = { ...REPORT, dryRun: true }
    const { data: output } = await ended(runEmailSyncCommand(rootDir, { dryRun: true }, print))
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args.find(arg => SYNC.test(arg)))).toEqual(['backend:syncEmail'])
    expect(output?.inbound).toBeNull()
  })
})

describe('a deployment without the support inbox', () => {
  it('reads as one, though the error quotes only the list of functions it has', async () => {
    const { runInboundSync } = await import('../../src/cli/email')
    const { ConvexCliError } = await vi.importActual<typeof import('#hub/convex-cli')>('#hub/convex-cli')
    // What `convex run` prints for a function it has not: the reason first, then the list, whose tail the message quotes.
    const missing = new ConvexCliError('convex run exited with code 1: • strips:writeCaptions • webhooks:replayWebhook', { code: 1, signal: null, timedOut: false, stderrTail: '• strips:writeCaptions • webhooks:replayWebhook', missingFunction: true })
    const throwing = (error: Error) => (async () => {
      throw error
    }) as never
    expect(await runInboundSync('.', {}, throwing(missing))).toBeNull()
    const failed = new ConvexCliError('convex run exited with code 1: • strips:writeCaptions', { code: 1, signal: null, timedOut: false, stderrTail: '• strips:writeCaptions' })
    await expect(runInboundSync('.', {}, throwing(failed))).rejects.toBe(failed)
  })
})
