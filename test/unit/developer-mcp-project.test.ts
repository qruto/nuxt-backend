import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { schemaUrl } from '../../src/cli/contract'
import type { DocsClient } from '../../src/mcp/docs'
import { createDeveloperMcpServer } from '../../src/mcp/server'
import checkSchema from '../../website/public/schemas/check.json'
import doctorSchema from '../../website/public/schemas/doctor.json'
import { schemaErrors } from '../helpers/json-schema'

// The developer MCP server's reads as a coding agent calls them (`doctor`,
// `capabilities`, `inbox`), over a real MCP client, against a project
// directory and a stand-in for the Convex CLI: the diagnostics engine runs
// for real, so the answers are the ones `doctor --json` prints.

const deployment = vi.hoisted(() => ({
  env: new Map<string, string>(),
  inbox: [] as Array<{ from: string, subject: string, text: string, receivedAt: number }>,
  inboxReads: [] as string[],
}))
vi.mock('#hub/convex-cli', async importOriginal => ({
  ...await importOriginal<typeof import('#hub/convex-cli')>(),
  runConvex: vi.fn(async (_rootDir: string, args: string[]) => {
    const words = args.filter(arg => arg !== '--prod')
    if (words[0] === 'env' && words[1] === 'list') return { stdout: [...deployment.env.keys()].join('\n'), stderr: '' }
    if (words[0] === 'env' && words[1] === 'get') return { stdout: `${deployment.env.get(words[2]!) ?? ''}\n`, stderr: '' }
    if (words[0] === 'run' && words.includes('email:inbox')) {
      deployment.inboxReads.push(words.at(-1)!)
      return { stdout: JSON.stringify(deployment.inbox), stderr: '' }
    }
    throw new Error(`convex ${words[0]} exited with code 1`)
  }),
}))

const docs: DocsClient = { call: async () => ({ content: [] }), line: async () => null }

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'developer-mcp-project-'))
  writeFileSync(join(dir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\nEMAIL_FROM=hello@panels.example\n')
  for (const name of ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'CONVEX_DEPLOYMENT', 'CONVEX_SELF_HOSTED_URL', 'BILLING_ACCESS_TOKEN', 'EMAIL_API_KEY', 'EMAIL_FROM', 'AUTH_SECRET', 'SITE_URL', 'BACKEND_ENVIRONMENT', 'NUXT_PUBLIC_BACKEND_URL']) vi.stubEnv(name, undefined)
  deployment.env = new Map([['AUTH_SECRET', 'a-secret-value-never-answered'], ['SITE_URL', 'https://panels.example'], ['BACKEND_ENVIRONMENT', 'development']])
  deployment.inbox = []
  deployment.inboxReads = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async () => {
    throw new TypeError('fetch failed')
  }))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A client connected to a fresh server for the project. */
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
    call,
    close: async () => {
      await client.close()
      await close()
    },
  }
}

describe('the reads, as an agent calls them', () => {
  it('check: the envelope check --json prints, for the steps asked for', async () => {
    const { call, close } = await connect()
    const report = (await call('check', { only: ['tests', 'setup'] })).data() as { ok: boolean, command: string, deployment: unknown, data: { steps: Array<{ name: string, status: string }>, unchecked: string[] } }
    expect(schemaErrors(checkSchema, report)).toEqual([])
    expect(report).toMatchObject({ command: 'check', deployment: { kind: 'cloud-dev' } })
    expect(report.data.steps.map(step => step.name)).toEqual(['tests', 'setup'])
    // This deployment lists its variables, and answers no `function-spec`.
    expect(report.data.unchecked).toEqual(['Tests: Vitest is not installed, so no test ran (npm install -D vitest convex-test @edge-runtime/vm @nuxt/test-utils @vue/test-utils happy-dom adds what function and page tests need).', 'The deployment: it did not answer, so its functions were not read.'])
    await close()
  })

  it('doctor: the envelope doctor --json prints, for the capabilities asked for, and a refusal for one it does not know', async () => {
    const { call, close } = await connect()
    const report = (await call('doctor', { only: ['auth'] })).data() as { data: { findings: Array<{ capability: string }>, capabilities: Array<{ name: string }> } }
    expect(schemaErrors(doctorSchema, report)).toEqual([])
    expect(report).toMatchObject({ schema: schemaUrl('doctor'), command: 'doctor', deployment: { kind: 'cloud-dev', id: 'dev:happy-otter-123' } })
    expect(report.data.findings.length).toBeGreaterThan(0)
    expect(report.data.findings.every(entry => entry.capability === 'auth')).toBe(true)
    expect(report.data.capabilities.map(entry => entry.name)).toEqual(['auth'])
    expect(await call('doctor', { only: ['telepathy'] })).toMatchObject({ isError: true, text: expect.stringContaining('Invalid arguments') })
    await close()
  }, 60_000)

  it('capabilities: each capability\'s state, as doctor --json reports it, without the findings', async () => {
    const { call, close } = await connect()
    const answer = (await call('capabilities')).data() as { deployment: unknown, status: string, capabilities: Array<{ name: string, docs: string }>, findings?: unknown }
    expect(answer.deployment).toEqual({ kind: 'cloud-dev', id: 'dev:happy-otter-123' })
    expect(answer.capabilities.map(entry => entry.name)).toEqual(expect.arrayContaining(['auth', 'billing', 'email']))
    expect(answer.capabilities.every(entry => entry.docs.startsWith('https://'))).toBe(true)
    expect(['ok', 'degraded', 'failing']).toContain(answer.status)
    expect(answer.findings).toBeUndefined()
    await close()
  }, 60_000)

  it('inbox: the dev deployment\'s newest code, as email inbox --json reads it, in the envelope', async () => {
    deployment.inbox = [{ from: 'hello@panels.example', subject: 'Your sign-in code', text: 'Your code is 482913', receivedAt: 1 }]
    const { call, close } = await connect()
    const answer = (await call('inbox', { address: 'delivered+agent@resend.dev' })).data()
    expect(answer).toMatchObject({ schema: schemaUrl('email inbox'), command: 'email inbox', ok: true, deployment: { kind: 'cloud-dev' }, data: { address: 'delivered+agent@resend.dev', code: '482913', messages: [{ subject: 'Your sign-in code', code: '482913' }] } })
    expect(deployment.inboxReads).toEqual([JSON.stringify({ address: 'delivered+agent@resend.dev' })])
    await close()
  })

  it('inbox: refuses a deployment that is not a development one, and an address with no dev inbox, reading nothing', async () => {
    deployment.env.set('BACKEND_ENVIRONMENT', 'production')
    const { call, close } = await connect()
    expect(await call('inbox')).toMatchObject({ isError: true, text: expect.stringContaining('BACKEND_ENVIRONMENT is production') })
    expect(await call('inbox', { address: 'someone@panels.example' })).toMatchObject({ isError: true, text: expect.stringContaining('has no dev inbox') })
    expect(deployment.inboxReads).toEqual([])
    await close()
  })

  it('inbox: refuses under --prod, where a code belongs to its owner\'s mailbox', async () => {
    const { call, close } = await connect({ prod: true })
    expect(await call('inbox')).toMatchObject({ isError: true, text: expect.stringContaining('--prod is refused') })
    expect(deployment.inboxReads).toEqual([])
    await close()
  })
})
