import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { runCommand } from 'citty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Envelope } from '../../src/cli/contract'
import { open, type OpenReport } from '../../src/cli/open'
import { ConvexCliError, runConvex } from '#hub/convex-cli'
import { schemaErrors } from '../helpers/json-schema'
import { asPerson } from '../helpers/person'

// `nuxt-backend open`: the address of each dashboard, and who gets a browser.
// The system's opener is a stand-in: no test opens one.

vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: vi.fn() }))
vi.mock('#hub/convex-cli', async importOriginal => ({ ...await importOriginal<typeof import('#hub/convex-cli')>(), runConvex: vi.fn() }))

let rootDir: string
let stdout: string[]

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'cli-open-'))
  writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\n')
  for (const name of ['CONVEX_DEPLOYMENT', 'CONVEX_DEPLOY_KEY', 'BILLING_PROVIDER']) vi.stubEnv(name, undefined)
  vi.mocked(runConvex).mockReset()
  vi.mocked(spawn).mockReset().mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { unref: () => {} })
    setImmediate(() => child.emit('spawn'))
    return child as unknown as ReturnType<typeof spawn>
  })
  stdout = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void stdout.push(args.map(String).join(' ')))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  process.exitCode = undefined
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

const schema = JSON.parse(readFileSync(new URL('../../website/public/schemas/open.json', import.meta.url), 'utf8')) as Record<string, unknown>
const run = (...args: string[]) => runCommand(open, { rawArgs: [...args, '--cwd', rootDir] })

/** `open --json`'s envelope, held to the published schema. */
async function opened(...args: string[]): Promise<Envelope<OpenReport | null>> {
  stdout = []
  await run(...args, '--json')
  const envelope = JSON.parse(stdout.join('\n')) as Envelope<OpenReport | null>
  expect(schemaErrors(schema, envelope)).toEqual([])
  return envelope
}

const atTerminal = (isTTY: boolean) => vi.spyOn(process, 'stdin', 'get').mockReturnValue({ isTTY } as typeof process.stdin)

describe('open', () => {
  it('names the dev deployment\'s dashboard by default, without asking the Convex CLI', async () => {
    expect((await opened()).data).toEqual({ target: 'convex', url: expect.stringContaining('happy-otter-123'), opened: false })
    expect(runConvex).not.toHaveBeenCalled()
  })

  it('reads production\'s from the Convex CLI', async () => {
    vi.mocked(runConvex).mockResolvedValueOnce({ stdout: 'https://dashboard.convex.dev/d/calm-fox-456\n', stderr: '' })
    expect((await opened('convex', '--prod')).data?.url).toBe('https://dashboard.convex.dev/d/calm-fox-456')
    expect(vi.mocked(runConvex).mock.calls[0]![1]).toEqual(['dashboard', '--no-open', '--prod'])
  })

  it('names the configured billing provider\'s dashboard, on its test side and its live one', async () => {
    expect((await opened('billing')).data?.url).toBe('https://sandbox.polar.sh/dashboard')
    writeFileSync(join(rootDir, '.env.local'), 'BILLING_PROVIDER=stripe\n')
    expect((await opened('billing')).data?.url).toBe('https://dashboard.stripe.com/test/dashboard')
    expect((await opened('billing', '--prod')).data?.url).toBe('https://dashboard.stripe.com/dashboard')
  })

  it('names the linked Vercel project\'s dashboard, and needs a person where none is linked', async () => {
    expect(await opened('vercel')).toMatchObject({ ok: false, data: null, errors: [{ code: 'vercel-unlinked', fix: 'npx vercel link' }] })
    expect(process.exitCode).toBe(3)
    mkdirSync(join(rootDir, '.vercel'))
    writeFileSync(join(rootDir, '.vercel/project.json'), JSON.stringify({ projectId: 'prj_1', orgId: 'team_1', projectName: 'panels' }))
    expect((await opened('vercel')).data?.url).toBe('https://vercel.com/d?to=%2F%5Bteam%5D%2Fpanels')
  })

  it('refuses a dashboard it does not know, and says when the deployment did not answer', async () => {
    expect(await opened('stripe')).toMatchObject({ errors: [{ code: 'usage', message: 'there is no dashboard named "stripe": name one of convex, vercel, billing, email.' }] })
    expect(process.exitCode).toBe(2)
    vi.mocked(runConvex).mockRejectedValueOnce(new ConvexCliError('convex dashboard timed out', { code: null, signal: 'SIGTERM', timedOut: true, stderrTail: '' }))
    await opened('convex', '--prod')
    expect(process.exitCode).toBe(4)
  })

  it('says a deployment has no dashboard the Convex CLI knows', async () => {
    vi.mocked(runConvex).mockResolvedValueOnce({ stdout: '`npx convex dashboard` is not supported for self-hosted deployments.\n', stderr: '' })
    expect(await opened('convex', '--prod')).toMatchObject({ data: null, errors: [{ code: 'no-dashboard' }] })
    expect(process.exitCode).toBe(2)
  })
})

describe('who gets a browser', () => {
  it('a person at a terminal does, beside the URL', async () => {
    asPerson()
    atTerminal(true)
    await run('email')
    expect(vi.mocked(spawn).mock.calls[0]![1]).toContain('https://resend.com/emails')
    expect(stdout).toEqual(['https://resend.com/emails'])
  })

  it.each<[string, boolean, () => void, string[]]>([
    ['no terminal', false, () => {}, []],
    ['CI', true, () => vi.stubEnv('CI', '1'), []],
    ['a coding agent', true, () => vi.stubEnv('CLAUDECODE', '1'), []],
    ['--json', true, () => {}, ['--json']],
  ])('%s gets the URL alone', async (_who, isTTY, stand, flags) => {
    asPerson()
    atTerminal(isTTY)
    stand()
    await run('email', ...flags)
    expect(spawn).not.toHaveBeenCalled()
    expect(stdout.join('\n')).toContain('https://resend.com/emails')
    expect(process.exitCode).toBeUndefined()
  })

  it('a person keeps the URL when the system opens none', async () => {
    asPerson()
    atTerminal(true)
    vi.mocked(spawn).mockImplementation(() => {
      const child = new EventEmitter()
      setImmediate(() => child.emit('error', new Error('spawn xdg-open ENOENT')))
      return child as unknown as ReturnType<typeof spawn>
    })
    await run('email')
    expect(stdout).toEqual(['https://resend.com/emails'])
    expect(process.exitCode).toBeUndefined()
  })
})
