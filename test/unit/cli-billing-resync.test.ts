import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCommand } from 'citty'
import { main } from '../../src/cli/main'
import type { BillingResyncReport } from '../../src/cli/billing/resync'
import type { Envelope } from '../../src/cli/contract'
import { ConvexCliError, runConvex } from '#hub/convex-cli'

// `nuxt-backend billing resync`: the CLI half. It queues the deployment's
// `backend:resyncEntitlements` and says what the first page queued; the
// paging and each entity's read run in
// test/convex-component/billing-accounts.test.ts. The deployment is a stub
// of `convex run`.

vi.mock('#hub/convex-cli', async importOriginal => ({ ...await importOriginal<typeof import('#hub/convex-cli')>(), runConvex: vi.fn() }))

let dir: string
let stdout: string[]
let stderr: string[]

beforeEach(() => {
  for (const name of ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT']) vi.stubEnv(name, undefined)
  dir = mkdtempSync(join(tmpdir(), 'nuxt-backend-resync-'))
  vi.mocked(runConvex).mockReset()
  stdout = []
  stderr = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void stdout.push(args.map(String).join(' ')))
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void stderr.push(args.map(String).join(' ')))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

async function resync(...args: string[]): Promise<Envelope<BillingResyncReport | null>> {
  await runCommand(main, { rawArgs: ['billing', 'resync', ...args, '--cwd', dir, '--json'] })
  return JSON.parse(stdout.join('\n')) as Envelope<BillingResyncReport | null>
}

describe('billing resync', () => {
  it('queues every billing entity on the dev deployment, and says the first page\'s count', async () => {
    vi.mocked(runConvex).mockResolvedValueOnce({ stdout: JSON.stringify({ queued: 100, more: true }), stderr: '' })
    expect(await resync()).toMatchObject({ ok: true, command: 'billing resync', data: { status: 'queued', queued: 100, more: true, entities: [] }, errors: [] })
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args)).toEqual([['run', 'backend:resyncEntitlements', '{}']])
    expect(stderr.join('\n')).toContain('started on the dev deployment, 100 billing entities on its first page, and more pages after it. It reads them in turn, at most one a second')
    // Where its outcome shows: each entity given up on, and the tally at the end.
    expect(stderr.join('\n')).toContain('(billing.resync_failed) and, at the end, how many were read (billing.resync_done): npx convex logs --history 100')
    expect(process.exitCode).toBeUndefined()
  })

  it('says so when the deployment has no billing entity yet', async () => {
    vi.mocked(runConvex).mockResolvedValueOnce({ stdout: JSON.stringify({ queued: 0, more: false }), stderr: '' })
    await runCommand(main, { rawArgs: ['billing', 'resync', '--cwd', dir] })
    expect(stdout.join('\n')).toContain('the dev deployment has no billing entity yet, so there is nothing to read.')
    expect(process.exitCode).toBeUndefined()
  })

  it('resyncs production with --prod --yes and a production key', async () => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', `prod:app|${randomBytes(8).toString('hex')}`)
    vi.mocked(runConvex).mockResolvedValueOnce({ stdout: JSON.stringify({ queued: 1, more: false }), stderr: '' })
    expect(await resync('--prod', '--yes')).toMatchObject({ deployment: { kind: 'production' }, data: { status: 'queued', queued: 1 } })
    expect(vi.mocked(runConvex).mock.calls[0]![1]).toEqual(['run', '--prod', 'backend:resyncEntitlements', '{}'])
  })

  it('refuses --prod without --yes, with the command that confirms it, and plans with --dry-run', async () => {
    expect(await resync('--prod')).toMatchObject({ ok: false, data: null, errors: [{ code: 'unconfirmed', fix: expect.stringContaining('billing resync --prod --cwd') }] })
    expect(process.exitCode).toBe(2)
    process.exitCode = undefined
    stdout = []
    expect(await resync('--prod', '--dry-run', '--entity', 'team_1')).toMatchObject({ ok: true, dryRun: true, data: { status: 'planned', entities: [{ id: 'team_1', outcome: 'planned' }] } })
    expect(process.exitCode).toBeUndefined()
    expect(runConvex).not.toHaveBeenCalled()
  })

  it('says the star of backend.ts exports it, when the deployment lacks it, and fails', async () => {
    vi.mocked(runConvex).mockRejectedValueOnce(new ConvexCliError('convex run exited with code 1', { code: 1, signal: null, timedOut: false, stderrTail: '• backend:resyncEntitlements', missingFunction: true }))
    const { errors: [error] } = await resync()
    expect(error!.code).toBe('backend-outdated')
    expect(error!.message).toContain('the deployment has no backend:resyncEntitlements')
    expect(error!.message).toContain('must keep `export * from \'nuxt-backend/api\'`')
    expect(process.exitCode).toBe(1)
  })

  it('fails when the deployment refuses it', async () => {
    vi.mocked(runConvex).mockRejectedValueOnce(new ConvexCliError('convex run exited with code 1: Billing is not configured', { code: 1, signal: null, timedOut: false, stderrTail: 'Billing is not configured' }))
    expect((await resync()).errors).toMatchObject([{ code: 'deployment-refused', message: expect.stringContaining('did not run the resync') }])
    expect(process.exitCode).toBe(1)
  })

  it.each([
    [[], 'prod', 'Unset it to act on your dev deployment. For production, run it with --prod --yes.'],
    [['--prod', '--yes'], 'preview', 'would act on that deployment instead of production'],
  ])('refuses %j with a %s deploy key, before it runs anything', async (args, type, message) => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', `${type}:app|${randomBytes(8).toString('hex')}`)
    await runCommand(main, { rawArgs: ['billing', 'resync', ...args, '--cwd', dir] })
    expect(stderr.join('\n')).toContain(message)
    expect(runConvex).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(2)
  })

  it('prints a refusal in the envelope too, so a script reads why', async () => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', `prod:app|${randomBytes(8).toString('hex')}`)
    expect(await resync()).toMatchObject({ ok: false, data: null, errors: [{ code: 'refused', message: expect.stringContaining('is a production deploy key') }] })
    expect(runConvex).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(2)
  })

  it('pages nothing for an app that bills entities of its own, and says to name them', async () => {
    vi.mocked(runConvex).mockResolvedValueOnce({ stdout: '"custom_entities"', stderr: '' })
    expect(await resync()).toMatchObject({ data: null, errors: [{ code: 'custom-entities', fix: 'npx nuxt-backend billing resync --entity <id>' }] })
    expect(process.exitCode).toBe(2)
  })

  it('stops when the provider knows none of the linked customers, and says the key is another account\'s', async () => {
    vi.mocked(runConvex).mockResolvedValue({ stdout: '"another_account"', stderr: '' })
    const { errors: [error], data } = await resync()
    expect(data).toBeNull()
    expect(error).toMatchObject({ code: 'another-account', fix: 'npx convex env set BILLING_ACCESS_TOKEN' })
    expect(error!.message).toContain('knows none of the customers the dev deployment\'s billing records link')
    expect(error!.message).toContain('npx nuxt-backend billing reset')
    expect(process.exitCode).toBe(2)

    stdout = []
    vi.stubEnv('CONVEX_DEPLOY_KEY', `prod:app|${randomBytes(8).toString('hex')}`)
    const { errors: [production] } = await resync('--prod', '--yes')
    expect(production).toMatchObject({ code: 'another-account', fix: 'npx convex env set --prod BILLING_ACCESS_TOKEN' })
    // It clears a dev deployment only.
    expect(production!.message).not.toContain('billing reset')
  })

  it('names the entities whose customer the provider does not know, and fails', async () => {
    vi.mocked(runConvex)
      .mockResolvedValueOnce({ stdout: '"unknown"', stderr: '' })
      .mockResolvedValueOnce({ stdout: '"synced"', stderr: '' })
    expect(await resync('--entity', 'team_1,team_2')).toMatchObject({
      data: { entities: [{ id: 'team_1', outcome: 'unknown' }, { id: 'team_2', outcome: 'synced' }] },
      errors: [{ code: 'customer-unknown', message: expect.stringContaining('does not know the customer of team_1, so its records were left as they were') }],
    })
    expect(process.exitCode).toBe(1)
  })

  it('reads the entities --entity names, one at a time, and says which an erasure is deleting', async () => {
    vi.mocked(runConvex)
      .mockResolvedValueOnce({ stdout: '"synced"', stderr: '' })
      .mockResolvedValueOnce({ stdout: '"gone"', stderr: '' })
      .mockResolvedValueOnce({ stdout: '"synced"', stderr: '' })
    expect((await resync('--entity', 'team_1, team_2,team_3')).data).toEqual({
      status: 'synced',
      queued: 0,
      more: false,
      entities: [{ id: 'team_1', outcome: 'synced' }, { id: 'team_2', outcome: 'gone' }, { id: 'team_3', outcome: 'synced' }],
    })
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args.at(-1))).toEqual(['{"entityId":"team_1"}', '{"entityId":"team_2"}', '{"entityId":"team_3"}'])
    expect(stderr.join('\n')).toContain('read the entitlements of 2 billing entities again on the dev deployment')
    expect(stderr.join('\n')).toContain('left team_2 alone: an erasure is deleting it')
    expect(process.exitCode).toBeUndefined()
  })

  it('reads on past an entity the provider kept refusing, names it, and fails', async () => {
    vi.mocked(runConvex)
      .mockResolvedValueOnce({ stdout: '"failed"', stderr: '' })
      .mockResolvedValueOnce({ stdout: '"synced"', stderr: '' })
    const report = await resync('--entity', 'team_1,team_2')
    expect(report).toMatchObject({
      data: { status: 'synced', entities: [{ id: 'team_1', outcome: 'failed' }, { id: 'team_2', outcome: 'synced' }] },
      errors: [{ code: 'entity-unread', message: expect.stringContaining('the provider kept refusing team_1'), fix: 'npx nuxt-backend billing resync --entity team_1' }],
    })
    expect(stderr.join('\n')).toContain('read the entitlements of 1 billing entity again')
    // Nothing to fix: run it again.
    expect(process.exitCode).toBe(4)
  })

  it('keeps the entities read before one the deployment refused', async () => {
    vi.mocked(runConvex)
      .mockResolvedValueOnce({ stdout: '"synced"', stderr: '' })
      .mockRejectedValueOnce(new ConvexCliError('convex run exited with code 1: rate limited', { code: 1, signal: null, timedOut: false, stderrTail: 'rate limited' }))
    expect(await resync('--entity', 'team_1,team_2,team_3')).toMatchObject({ ok: false, data: { entities: [{ id: 'team_1', outcome: 'synced' }] } })
    expect(runConvex).toHaveBeenCalledTimes(2)
    expect(process.exitCode).toBe(1)
  })

  it('names the entities the provider refused and those never reached, when the run stops', async () => {
    vi.mocked(runConvex)
      .mockResolvedValueOnce({ stdout: '"failed"', stderr: '' })
      .mockRejectedValueOnce(new ConvexCliError('convex run exited with code 1: rate limited', { code: 1, signal: null, timedOut: false, stderrTail: 'rate limited' }))
    const { errors } = await resync('--entity', 'team_1,team_2,team_3')
    expect(errors.map(error => error.fix)).toEqual([null, 'npx nuxt-backend billing resync --entity team_1', 'npx nuxt-backend billing resync --entity team_2,team_3'])
  })

  it.each([
    [' , ', 'name at least one billing entity id'],
    [Array.from({ length: 101 }, (_, i) => `team_${i}`).join(','), 'at most 100 entities at a time'],
  ])('refuses an --entity list it cannot run (%#)', async (list, message) => {
    const report = await resync('--entity', list)
    expect(report.errors).toMatchObject([{ code: 'refused', message: expect.stringContaining(message) }])
    expect(runConvex).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(2)
  })
})
