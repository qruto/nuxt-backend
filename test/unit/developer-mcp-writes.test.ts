import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpgradeReport } from '../../src/cli/upgrade'
import type { Diagnosis } from '../../src/diagnostics/engine'
import type { EnvPushRunResult } from '../../src/env-push'
import type { DocsClient } from '../../src/mcp/docs'
import { createDeveloperMcpServer } from '../../src/mcp/server'
import upgradeSchema from '../../website/public/schemas/upgrade.json'
import { schemaErrors } from '../helpers/json-schema'

// The developer MCP server's writes, `fix`, `upgrade` and `env_push`: each
// plans by default, and runs its command only with `dry_run: false` and
// `confirm: true`. The engine's repairs, the upgrade run and the env push
// are stand-ins that count their calls, so a test sees what would write.

const runs = vi.hoisted(() => ({ repair: 0, upgrade: [] as boolean[], envPush: [] as boolean[] }))

const diagnosis: Diagnosis = {
  findings: [],
  report: { deployment: { kind: 'cloud-dev', id: 'dev:happy-otter-123' }, status: 'ok', capabilities: [], summary: '' },
  project: { package: '^0.7.0', installed: '0.7.0', backend: null },
}

vi.mock('../../src/diagnostics/engine', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/diagnostics/engine')>(),
  diagnose: vi.fn(async () => diagnosis),
  repair: vi.fn(async () => {
    runs.repair++
    return { repairs: ['scaffold', 'env'], failed: ['env'] }
  }),
}))

vi.mock('../../src/cli/upgrade', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/cli/upgrade')>(),
  runUpgrade: vi.fn(async (_rootDir: string, { dryRun }: { dryRun: boolean }): Promise<UpgradeReport> => {
    runs.upgrade.push(dryRun)
    return {
      from: '0.6.0',
      to: '0.7.0',
      dryRun,
      scaffold: { written: [], changes: [] },
      layout: { moved: false, replaced: [], kept: [], delete: [] },
      api: { added: [], removed: [], changed: [] },
      ejected: [],
      migrations: { deployment: 'dev', state: dryRun ? 'pending' : 'done', migrations: [] },
      pools: { state: dryRun ? 'pending' : 'none', pools: [], failed: [] },
      erasures: { state: 'none', deletions: 0, due: 0, retries: 0, sweeps: [] },
      next: [],
    }
  }),
}))

vi.mock('../../src/env-push', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/env-push')>(),
  runEnvPush: vi.fn(async (_rootDir: string, { dryRun }: { dryRun: boolean }): Promise<EnvPushRunResult> => {
    runs.envPush.push(dryRun)
    return {
      deployment: 'dev:happy-otter-123',
      dev: true,
      deployedNames: ['SITE_URL'],
      results: [{ action: { name: 'AUTH_SECRET', action: 'set', detail: 'generated' }, outcome: dryRun ? 'planned' : 'set' }],
      missingRequired: [],
    } as unknown as EnvPushRunResult
  }),
}))

const docs: DocsClient = { call: async () => ({ content: [] }), line: async () => null }

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'developer-mcp-writes-'))
  writeFileSync(join(dir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\n')
  for (const name of ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT', 'CONVEX_SELF_HOSTED_URL']) vi.stubEnv(name, undefined)
  runs.repair = 0
  runs.upgrade = []
  runs.envPush = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function connect({ prod = false } = {}) {
  const { server, close } = createDeveloperMcpServer({ rootDir: dir, prod, docs })
  const client = new Client({ name: 'test', version: '0' })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args }) as { content: Array<{ text: string }>, isError?: boolean }
    const text = result.content.map(item => item.text).join('\n')
    return { text, isError: result.isError === true, data: () => JSON.parse(text) as Record<string, unknown> }
  }
  return {
    client,
    call,
    close: async () => {
      await client.close()
      await close()
    },
  }
}

describe('the write tools', () => {
  it('plan by default, and write nothing', async () => {
    const { call, close } = await connect()
    expect((await call('fix')).data()).toMatchObject({ command: 'doctor', dryRun: true, data: { repairs: expect.any(Array) } })
    const plan = (await call('upgrade')).data()
    expect(schemaErrors(upgradeSchema, plan)).toEqual([])
    expect(plan).toMatchObject({ command: 'upgrade', dryRun: true })
    expect((await call('env_push')).data()).toMatchObject({ command: 'env push', dryRun: true, ok: true, data: { results: [{ name: 'AUTH_SECRET', outcome: 'planned' }] } })
    expect(runs).toEqual({ repair: 0, upgrade: [true], envPush: [true] })
    await close()
  })

  it('refuse dry_run: false without confirm: true, and run nothing', async () => {
    const { call, close } = await connect()
    for (const name of ['fix', 'upgrade', 'env_push']) {
      expect(await call(name, { dry_run: false }), name).toMatchObject({ isError: true, text: expect.stringContaining('confirm: true') })
    }
    expect(runs).toEqual({ repair: 0, upgrade: [], envPush: [] })
    await close()
  })

  it('write with dry_run: false and confirm: true, answering the run\'s envelope', async () => {
    const { call, close } = await connect()
    const fixed = (await call('fix', { dry_run: false, confirm: true })).data()
    // A repair that failed is in errors, as it makes `doctor --fix` exit 1.
    expect(fixed).toMatchObject({ command: 'doctor', dryRun: false, ok: false, data: { repairs: ['scaffold', 'env'] }, errors: [{ code: 'repair-failed' }] })
    const upgraded = (await call('upgrade', { dry_run: false, confirm: true })).data()
    expect(schemaErrors(upgradeSchema, upgraded)).toEqual([])
    expect(upgraded).toMatchObject({ command: 'upgrade', dryRun: false, ok: true, data: { migrations: { state: 'done' } } })
    expect((await call('env_push', { dry_run: false, confirm: true })).data()).toMatchObject({ command: 'env push', dryRun: false, data: { results: [{ outcome: 'set' }] } })
    expect(runs).toEqual({ repair: 1, upgrade: [false], envPush: [false] })
    await close()
  })

  it('refuse to plan or write once the package was updated under the running server, and the reads say so', async () => {
    const install = (version: string) => {
      mkdirSync(join(dir, 'node_modules/nuxt-backend'), { recursive: true })
      writeFileSync(join(dir, 'node_modules/nuxt-backend/package.json'), JSON.stringify({ name: 'nuxt-backend', version }))
    }
    install('0.7.0')
    const { call, close } = await connect()
    expect((await call('upgrade_plan')).data()).toMatchObject({ command: 'upgrade', dryRun: true })
    runs.upgrade = []

    install('99.1.0')
    for (const name of ['upgrade_plan', 'upgrade', 'fix', 'env_push']) {
      for (const args of name === 'upgrade_plan' ? [{}] : [{}, { dry_run: false, confirm: true }]) {
        expect(await call(name, args), name).toMatchObject({ isError: true, text: expect.stringMatching(/refused, and nothing changed: .*99\.1\.0.*[Rr]estart/s) })
      }
    }
    expect(runs).toEqual({ repair: 0, upgrade: [], envPush: [] })
    const read = await call('capabilities')
    expect(read.isError).toBe(false)
    expect(read.text).toMatch(/"status": "ok"[\s\S]*99\.1\.0.*[Rr]estart/)
    await close()

    // Started again, it runs the version installed.
    const restarted = await connect()
    expect((await restarted.call('upgrade_plan')).data()).toMatchObject({ command: 'upgrade' })
    await restarted.close()
  })

  it('refuse a dev write while CONVEX_DEPLOY_KEY selects another deployment', async () => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', 'prod:calm-fox-456|secret')
    const { call, close } = await connect()
    expect(await call('fix', { dry_run: false, confirm: true })).toMatchObject({ isError: true, text: expect.stringContaining('fix refused, and nothing changed') })
    expect(await call('upgrade', { dry_run: false, confirm: true })).toMatchObject({ isError: true, text: expect.stringContaining('upgrade refused, and nothing changed') })
    expect(await call('env_push', { dry_run: false, confirm: true })).toMatchObject({ isError: true, text: expect.stringContaining('env_push refused, and nothing changed') })
    expect(runs).toEqual({ repair: 0, upgrade: [], envPush: [] })
    await close()
  })

  it('are not listed with --prod, and a call to one is refused, naming the terminal', async () => {
    const { client, call, close } = await connect({ prod: true })
    const { tools } = await client.listTools()
    expect(tools.map(tool => tool.name)).not.toEqual(expect.arrayContaining(['fix']))
    expect(tools.every(tool => tool.annotations?.readOnlyHint === true)).toBe(true)
    expect(await call('upgrade', { dry_run: false, confirm: true })).toMatchObject({ isError: true, text: expect.stringContaining('--prod --yes') })
    expect(runs).toEqual({ repair: 0, upgrade: [], envPush: [] })
    await close()
  })
})
