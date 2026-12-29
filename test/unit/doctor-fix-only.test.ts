import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from 'citty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runConvex } from '#hub/convex-cli'
import { main } from '../../src/cli/main'
import type { CapabilityName } from '../../src/convex/core/capabilities'
import { PUSH_DEPLOYMENT_ENV } from '../../src/diagnostics/repairs'

// `doctor --fix --only <capability>`: the env push it makes sets that
// capability's names alone, on the deployment and in .env.local.

vi.mock('#hub/convex-cli', async importOriginal => ({
  ...await importOriginal<typeof import('#hub/convex-cli')>(),
  runConvex: vi.fn(async (_rootDir: string, args: string[]) => ({ stdout: args[1] === 'list' ? 'AUTH_SECRET\nSITE_URL\n' : '', stderr: '' })),
}))

const LOCAL = 'CONVEX_DEPLOYMENT=dev:happy-otter-123\nAI_GATEWAY_API_KEY=gateway\nBILLING_ACCESS_TOKEN=token\nEMAIL_API_KEY=re_key\n'

let rootDir: string
let lines: string[]

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'doctor-fix-only-'))
  writeFileSync(join(rootDir, '.env.local'), LOCAL)
  for (const name of ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT', 'CONVEX_DEPLOYMENT_TOKEN']) vi.stubEnv(name, undefined)
  vi.mocked(runConvex).mockClear()
  lines = []
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

/** The names set on the deployment by the env push of a run limited to `only`. */
async function pushed(only?: CapabilityName, prod = false): Promise<string[]> {
  await PUSH_DEPLOYMENT_ENV.run({ rootDir, prod, interactive: false, confirm: async () => true, print: line => void lines.push(line), wants: capability => !only || capability === only })
  return vi.mocked(runConvex).mock.calls.flatMap(([, args]) => args[1] === 'set' ? [args.at(-1)!] : [])
}

describe('doctor --fix --only', () => {
  it('sets the names of the capabilities it names, and no other', async () => {
    expect(await pushed('ai')).toEqual(['AI_GATEWAY_API_KEY'])
    expect(lines.join('\n')).not.toMatch(/BILLING_|EMAIL_|PUSH_/)
    // No key pair is made for a capability the run leaves alone.
    expect(readFileSync(join(rootDir, '.env.local'), 'utf8')).toBe(LOCAL)
  })

  it('leaves the rest of production alone too, and asks for no name of theirs', async () => {
    vi.mocked(runConvex).mockImplementationOnce(async () => ({ stdout: '', stderr: '' }))
    expect(await pushed('billing', true)).toEqual(['BILLING_ACCESS_TOKEN'])
    expect(lines.join('\n')).not.toContain('Required env missing')
  })

  it('without --only sets them all', async () => {
    expect(await pushed()).toEqual(expect.arrayContaining(['AI_GATEWAY_API_KEY', 'BILLING_ACCESS_TOKEN', 'EMAIL_API_KEY', 'BACKEND_ENVIRONMENT', 'PUSH_PUBLIC_KEY']))
  })

  it.each(['', ' , '])('refuses an --only that names nothing (%j), which would repair everything', async (only) => {
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((line: string) => void errors.push(line))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await runCommand(main, { rawArgs: ['doctor', '--fix', `--only=${only}`, '--cwd', rootDir] })
    expect(process.exitCode).toBe(2)
    expect(errors.join('\n')).toContain('--only names no capability')
    expect(runConvex).not.toHaveBeenCalled()
  })
})
