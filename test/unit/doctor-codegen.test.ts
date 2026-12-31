import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scaffoldFindings } from '../../src/diagnostics/checks/data'

// `convex-codegen`: whether `_generated` is there, and whether a host that
// builds from the repository gets it. `convex deploy` builds the app before
// it writes the folder, so an ignored one stops the app's first deploy.

let rootDir: string

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'doctor-codegen-'))
  // A git hook names its own repository to every child process.
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) vi.stubEnv(name, undefined)
})
afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

const codegen = async () => (await scaffoldFindings(rootDir, async () => null)).find(finding => finding.id === 'convex-codegen')
const generate = () => mkdirSync(join(rootDir, 'backend/_generated'), { recursive: true })

describe('convex-codegen', () => {
  it('warns when codegen has not run', async () => {
    expect(await codegen()).toMatchObject({ status: 'warn', message: expect.stringContaining('backend/_generated missing'), fixHint: 'Run: npx nuxt-backend dev' })
  })

  it('passes with the folder, in a repository and out of one', async () => {
    generate()
    expect(await codegen()).toMatchObject({ status: 'pass' })
    execFileSync('git', ['init', '--quiet'], { cwd: rootDir })
    expect(await codegen()).toMatchObject({ status: 'pass' })
  })

  it('warns when git ignores the folder, which a host then builds without', async () => {
    generate()
    execFileSync('git', ['init', '--quiet'], { cwd: rootDir })
    writeFileSync(join(rootDir, '.gitignore'), 'backend/_generated\n')
    expect(await codegen()).toMatchObject({ status: 'warn', message: expect.stringContaining('.gitignore names it'), fixHint: 'Take backend/_generated out of .gitignore and commit it.' })
  })
})
