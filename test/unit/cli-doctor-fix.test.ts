import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from 'citty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { main, removedCommand } from '../../src/cli/main'
import { diagnose, repair, type Diagnosis } from '../../src/diagnostics/engine'
import { asPerson } from '../helpers/person'

// `doctor --fix` as the command wires it: who may be asked, when `--yes` is
// implied, and how a repair that failed reads in the envelope. The repairs
// and the checks are the engine's, stubbed here; their own tests are
// diagnostics-engine and provider-fix.

vi.mock('../../src/diagnostics/engine', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/diagnostics/engine')>(),
  diagnose: vi.fn(),
  repair: vi.fn(),
}))

/** A run with nothing to report: every finding passed. */
const CLEAN: Diagnosis = {
  findings: [],
  report: { deployment: { kind: 'cloud-dev', id: 'dev:happy-otter-123' }, status: 'ok', capabilities: [], summary: '' },
  project: { package: '^0.7.0', installed: '0.7.0', backend: null },
}

let rootDir: string
let stdout: string[]

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'doctor-fix-'))
  stdout = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => void stdout.push(line))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(diagnose).mockResolvedValue(CLEAN)
  vi.mocked(repair).mockResolvedValue({ repairs: ['project files', 'env push', 'first administrator', 'email sync', 'provider settings'], failed: [] })
  asPerson()
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

const terminal = (isTTY: boolean) => vi.spyOn(process, 'stdin', 'get').mockReturnValue({ isTTY } as typeof process.stdin)
const doctor = (...args: string[]) => runCommand(main, { rawArgs: ['doctor', '--fix', ...args, '--cwd', rootDir] })
const confirmation = () => vi.mocked(repair).mock.calls.at(-1)![1]

describe('doctor --fix', () => {
  it('prints ok: false and exits 1 when email sync failed, with every finding passing', async () => {
    terminal(false)
    vi.mocked(repair).mockResolvedValue({ repairs: ['project files', 'env push', 'first administrator', 'email sync', 'provider settings'], failed: ['email sync'] })
    await doctor('--json')
    const envelope = JSON.parse(stdout.join('\n')) as { ok: boolean, errors: Array<{ code: string, message: string }> }
    expect(envelope.ok).toBe(false)
    expect(envelope.errors).toEqual([expect.objectContaining({ code: 'repair-failed', message: expect.stringContaining('email sync') })])
    expect(process.exitCode).toBe(1)
  })

  it('under --json at a terminal, asks nothing and without --yes makes no change a person would confirm', async () => {
    terminal(true)
    await doctor('--json')
    expect(confirmation()).toMatchObject({ interactive: false, yes: false })
    await doctor('--json', '--yes')
    expect(confirmation()).toMatchObject({ interactive: false, yes: true })
  })

  it('asks at a terminal, and implies --yes where nobody can answer', async () => {
    terminal(true)
    await doctor()
    expect(confirmation()).toMatchObject({ interactive: true, yes: false })
    terminal(false)
    await doctor('--json')
    expect(confirmation()).toMatchObject({ interactive: false, yes: true })
    vi.stubEnv('CLAUDECODE', '1')
    terminal(true)
    await doctor()
    expect(confirmation()).toMatchObject({ interactive: false, yes: true })
  })
})

describe('the commands 0.7 took away', () => {
  it('name what runs instead, where citty would only say the command is unknown', () => {
    expect(removedCommand(['status'])).toContain('npx nuxt-backend doctor')
    expect(removedCommand(['status', '--json'])).toContain('doctor --json')
    expect(removedCommand(['inbox', 'delivered@resend.dev'])).toContain('npx nuxt-backend email inbox')
    expect(removedCommand(['doctor'])).toBeUndefined()
    expect(removedCommand(['email', 'inbox'])).toBeUndefined()
    expect(removedCommand([])).toBeUndefined()
  })
})
