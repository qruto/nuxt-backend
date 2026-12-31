import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runCommand } from 'citty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCheck, type CheckData } from '../../src/check/run'
import { failedStep } from '../../src/check/steps'
import { testFailures } from '../../src/check/tests'
import { typeErrors, unseenFiles } from '../../src/check/types'
import type { Envelope } from '../../src/cli/contract'
import { main } from '../../src/cli/main'
import { isInstalled } from '../../src/project-bin'
import checkSchema from '../../website/public/schemas/check.json'
import { schemaErrors } from '../helpers/json-schema'
// Loaded ahead of the runs: the first import of it compiles most of the CLI.
import '../../src/cli/check'

// `nuxt-backend check` in a project whose Nuxt and Vitest are fakes: real
// Node scripts under node_modules, which print what the test put in the
// project, so the runs, the exit codes and the report file are real. The
// diagnostics engine runs for real, over no deployment.

vi.mock('#hub/convex-cli', async importOriginal => ({
  ...await importOriginal<typeof import('#hub/convex-cli')>(),
  runConvex: vi.fn(async () => {
    throw new Error('convex env exited with code 1')
  }),
}))

let rootDir: string
let out: string[]
beforeEach(() => {
  rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'nuxt-backend-check-')))
  for (const name of ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'CONVEX_DEPLOYMENT', 'CONVEX_SELF_HOSTED_URL', 'CONVEX_SELF_HOSTED_ADMIN_KEY']) vi.stubEnv(name, undefined)
  out = []
  vi.spyOn(console, 'log').mockImplementation((...lines: unknown[]) => void out.push(lines.join(' ')))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  put('package.json', JSON.stringify({ name: 'app', private: true }))
  put('package-lock.json', '{}')
})
afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

function put(file: string, text: string): void {
  mkdirSync(dirname(join(rootDir, file)), { recursive: true })
  writeFileSync(join(rootDir, file), text)
}

/** A package in the project's node_modules, its CLI the script given. */
function install(name: string, script = ''): void {
  put(`node_modules/${name}/package.json`, JSON.stringify({ name, version: '1.0.0', type: 'module', bin: { [name]: 'cli.mjs' } }))
  put(`node_modules/${name}/cli.mjs`, script)
}

/** Nuxt with its type checker: `typecheck` prints `output` and exits 2, or passes without one. */
function installNuxt(output = ''): void {
  for (const name of ['typescript', 'vue-tsc']) install(name)
  install('nuxt', `if (process.argv[2] !== 'typecheck') process.exit(9)\nprocess.stdout.write(${JSON.stringify(output)})\nprocess.exit(${output ? 2 : 0})\n`)
}

/** Vitest that writes `report` where its JSON reporter is told to. */
function installVitest(report: unknown, code = 0): void {
  install('vitest', `import { writeFileSync } from 'node:fs'
const file = process.argv.find(arg => arg.startsWith('--outputFile.json=')).slice('--outputFile.json='.length)
if (process.argv[2] !== 'run' || process.env.CI !== '1') process.exit(9)
${report === null ? '' : `writeFileSync(file, ${JSON.stringify(JSON.stringify(report))})`}
process.stderr.write('Unhandled error: the socket closed\\n')
process.exit(${code})
`)
}

/** `_generated/api.d.ts` as codegen writes it for these modules. */
const generated = (...modules: string[]) => put('backend/_generated/api.d.ts', `${modules.map(name => `import type * as ${name.replaceAll('/', '_')} from "../${name}.js";`).join('\n')}
declare const fullApi: ApiFromModules<{
${modules.map(name => `  "${name}": typeof ${name.replaceAll('/', '_')};`).join('\n')}
}>;
`)

const passed = { numTotalTests: 3, numPassedTests: 3, testResults: [] }
const types = () => runCheck(rootDir, { only: ['types'] }, () => {})
const tests = () => runCheck(rootDir, { only: ['tests'] }, () => {})

describe('the types step', () => {
  it('passes once the checker does and the backend was in its sight', async () => {
    installNuxt()
    put('backend/notes.ts', 'export const list = 1\n')
    generated('notes')
    const { data, errors } = await types()
    expect(data.steps).toEqual([{ name: 'types', status: 'pass', summary: 'no type errors in the app or in backend/' }])
    expect(errors).toEqual([])
  })

  it('never passes before codegen has run: the backend and every api call went unchecked', async () => {
    installNuxt()
    put('backend/notes.ts', 'export const list = 1\n')
    const { data, errors, next } = await types()
    expect(data.steps[0]).toMatchObject({ status: 'fail', summary: 'no type errors in the app, but backend/ was not checked' })
    expect(errors).toMatchObject([{ code: 'backend-types-missing', fix: 'npx nuxt-backend dev --anonymous' }])
    expect(next).toEqual(['npx nuxt-backend dev --anonymous'])
  })

  it('takes the stub Convex writes before a push for no types at all', async () => {
    installNuxt()
    put('backend/notes.ts', 'export const list = 1\n')
    put('backend/_generated/api.d.ts', 'import type { AnyApi } from "convex/server";\nexport declare const api: AnyApi;\nexport declare const internal: AnyApi;\n')
    expect((await types()).errors).toMatchObject([{ code: 'backend-types-missing', message: expect.stringContaining('backend/_generated has no types yet') as string }])
  })

  it('starts the backend on the deployment the project has', async () => {
    installNuxt()
    put('.env.local', 'CONVEX_DEPLOYMENT=dev:brave-fox-123\n')
    put('backend/notes.ts', 'export const list = 1\n')
    expect((await types()).next).toEqual(['npx nuxt-backend dev'])
  })

  it('names each type error by its place, once, after what it could not see', async () => {
    const wrong = 'app/pages/notes.vue(4,7): error TS2322: Type \'string\' is not assignable to type \'number\'.\n'
    installNuxt(`${wrong}${wrong}`)
    put('backend/notes.ts', 'export const list = 1\n')
    put('backend/later.ts', 'export const list = 1\n')
    generated('notes')
    const { data, errors } = await types()
    expect(data.steps[0]!.summary).toBe('1 type error; part of backend/ was not checked')
    expect(errors).toMatchObject([
      { code: 'backend-types-stale', message: expect.stringContaining('backend/later.ts is newer than backend/_generated') as string },
      { code: 'type-error', message: 'app/pages/notes.vue:4:7 TS2322: Type \'string\' is not assignable to type \'number\'.' },
    ])
  })

  it('counts several errors, and names every file it could not see', async () => {
    installNuxt('error TS1: one\nerror TS2: two\n')
    for (const name of ['notes', 'later', 'latest']) put(`backend/${name}.ts`, 'export const list = 1\n')
    generated('notes')
    const { data, errors } = await types()
    expect(data.steps[0]!.summary).toBe('2 type errors; part of backend/ was not checked')
    expect(errors![0]!.message).toMatch(/^backend\/later\.ts, backend\/latest\.ts are newer than backend\/_generated, so they went unchecked/)
  })

  it('quotes the checker when it failed without a type error', async () => {
    installNuxt('ERROR  Cannot read nuxt.config\n')
    expect((await types()).errors).toEqual([{ code: 'type-check-failed', message: '`nuxt typecheck` failed: ERROR  Cannot read nuxt.config' }])
  })

  it('says what to install when it cannot check', async () => {
    expect((await types()).errors).toMatchObject([{ code: 'nuxt-missing', fix: 'npm install' }])
    install('nuxt')
    // The suite's own temp directory has no node_modules above it, or the app would find those.
    if (!isInstalled(rootDir, 'typescript')) expect((await types()).errors).toMatchObject([{ code: 'type-checker-missing', fix: 'npm install -D typescript@6 vue-tsc' }])
  })
})

describe('what the type check reads', () => {
  it('takes a diagnostic with a place or without one, and nothing else', () => {
    expect(typeErrors('Nuxt 4\napp.vue(1,2): error TS1: one\r\nerror TS6053: File not found.\n  Types of property do not match.\n')).toEqual(['app.vue:1:2 TS1: one', 'TS6053: File not found.'])
  })

  it('finds the files codegen has not seen, by the rules Convex leaves files out', () => {
    for (const file of ['seen.ts', 'billing/plans.ts', 'billing/later.ts', 'schema.ts', 'convex.config.ts', 'notes.test.ts', 'counter/convex.config.ts', 'counter/count.ts', 'my notes.ts']) put(`backend/${file}`, 'export const value = 1\n')
    put('backend/empty.ts', '// nothing yet\n')
    generated('seen', 'billing/plans')
    expect(unseenFiles(rootDir)).toEqual(['backend/billing/later.ts'])
  })

  it('claims nothing about a list it cannot read, and nothing about the site\'s own backend', () => {
    put('backend/notes.ts', 'export const list = 1\n')
    put('backend/_generated/api.d.ts', 'export declare const api: any\n')
    expect(unseenFiles(rootDir)).toEqual([])
    expect(unseenFiles(join(process.cwd(), 'website'))).toEqual([])
  })
})

describe('the tests step', () => {
  it('is skipped, and said to be unchecked, without Vitest or without a test', async () => {
    const without = await tests()
    expect(without.errors).toEqual([])
    expect(without.data).toEqual({ steps: [{ name: 'tests', status: 'skipped', summary: 'Vitest is not installed, so no test ran (npm install -D vitest convex-test @edge-runtime/vm @nuxt/test-utils @vue/test-utils happy-dom adds what function and page tests need)' }], unchecked: ['Tests: Vitest is not installed, so no test ran (npm install -D vitest convex-test @edge-runtime/vm @nuxt/test-utils @vue/test-utils happy-dom adds what function and page tests need).'] })
    installVitest({ numTotalTests: 0, numPassedTests: 0, testResults: [] })
    expect((await tests()).data.steps[0]).toMatchObject({ status: 'skipped', summary: 'Vitest found no test' })
  })

  it('counts what passed', async () => {
    installVitest(passed)
    expect((await tests()).data).toEqual({ steps: [{ name: 'tests', status: 'pass', summary: '3 of 3 tests passed' }], unchecked: [] })
  })

  it('never counts a test marked to be skipped as checked', async () => {
    installVitest({ numTotalTests: 2, numPassedTests: 0, testResults: [] })
    expect((await tests()).data.steps[0]).toMatchObject({ status: 'skipped', summary: 'all 2 tests are marked to be skipped, so no test ran' })
    installVitest({ numTotalTests: 1, numPassedTests: 0, testResults: [] })
    expect((await tests()).data.unchecked).toEqual(['Tests: the one test is marked to be skipped, so no test ran.'])
    installVitest({ numTotalTests: 3, numPassedTests: 1, testResults: [] })
    expect((await tests()).data.unchecked).toEqual(['Tests: 2 of 3 are marked to be skipped and did not run.'])
    installVitest({ numTotalTests: 3, numPassedTests: 2, testResults: [] })
    expect((await tests()).data).toEqual({ steps: [{ name: 'tests', status: 'pass', summary: '2 of 3 tests passed' }], unchecked: ['Tests: 1 of 3 is marked to be skipped and did not run.'] })
  })

  it('names each failed test by its file, without the stack', async () => {
    installVitest({ numTotalTests: 2, numPassedTests: 1, testResults: [
      { name: join(rootDir, 'test/notes.test.ts'), status: 'failed', assertionResults: [{ fullName: 'notes lists', status: 'failed', failureMessages: ['AssertionError: expected 1 to be 2\n    at /app/test/notes.test.ts:3:9'] }, { fullName: 'notes adds', status: 'passed' }] },
    ] }, 1)
    const { data, errors } = await tests()
    expect(data.steps[0]!.summary).toBe('1 failed')
    expect(errors).toEqual([{ code: 'test-failed', message: 'test/notes.test.ts › notes lists: AssertionError: expected 1 to be 2' }])
  })

  it('fails with what Vitest printed when it failed outside a test, report or none', async () => {
    installVitest(passed, 1)
    expect((await tests()).errors).toEqual([{ code: 'test-run-failed', message: 'Vitest failed: Unhandled error: the socket closed' }])
    installVitest(null, 1)
    expect((await tests()).errors).toMatchObject([{ code: 'test-run-failed' }])
  })

  it('names a file that failed before its tests ran', () => {
    expect(testFailures({ numTotalTests: 0, numPassedTests: 0, testResults: [{ name: '/app/a.test.ts', status: 'failed', message: 'Cannot find module \'./b\'', assertionResults: [] }] }, '/app')).toEqual([{ code: 'test-failed', message: 'a.test.ts: Cannot find module \'./b\'' }])
    expect(testFailures({ numTotalTests: 1, numPassedTests: 0, testResults: [{ name: '/app/a.test.ts', status: 'failed', assertionResults: [{ fullName: 'adds', status: 'failed', failureMessages: null }] }] }, '/app')).toEqual([{ code: 'test-failed', message: 'a.test.ts › adds: it failed without a message' }])
  })
})

describe('the setup step', () => {
  it('says that a configured deployment did not answer, and does not ask for a new one', async () => {
    put('.env.local', 'CONVEX_DEPLOYMENT=dev:brave-fox-123\n')
    const { data, deployment } = await runCheck(rootDir, { only: ['setup'] }, () => {})
    expect(deployment).toMatchObject({ kind: 'cloud-dev' })
    expect(data.unchecked).toEqual(['The deployment: it did not answer, so its variables and functions were not read.'])
  })
})

describe('the check command', () => {
  const run = (...args: string[]) => runCommand(main, { rawArgs: ['check', ...args, '--cwd', rootDir] })

  it('answers one envelope that says what it did not check, and holds to its published schema', async () => {
    installNuxt()
    put('backend/notes.ts', 'export const list = 1\n')
    await run('--json')
    const printed = JSON.parse(out.join('\n')) as Envelope<CheckData>
    expect(schemaErrors(checkSchema, printed)).toEqual([])
    expect(printed).toMatchObject({ ok: false, command: 'check', deployment: { kind: 'none' } })
    expect(printed.data.steps.map(step => step.name)).toEqual(['types', 'tests', 'setup'])
    expect(printed.data.unchecked).toEqual(['Tests: Vitest is not installed, so no test ran (npm install -D vitest convex-test @edge-runtime/vm @nuxt/test-utils @vue/test-utils happy-dom adds what function and page tests need).', expect.stringMatching(/^The deployment: none is configured/) as string])
    // One start of the backend, not one for the types and another for the setup.
    expect(printed.next.filter(command => command.startsWith('npx nuxt-backend dev'))).toEqual(['npx nuxt-backend dev --anonymous'])
    expect(process.exitCode).toBe(1)
  })

  it('prints the verdict last, and never calls a run passed that left something out', async () => {
    installVitest(passed)
    await run('--only', 'tests')
    expect(out.at(-1)).toMatch(/✓ tests: 3 of 3 tests passed\n\n\[nuxt-backend\] check passed$/)
    rmSync(join(rootDir, 'node_modules'), { recursive: true })
    await run('--only', 'tests')
    expect(out.at(-1)).toMatch(/nothing failed, and the list above was not checked$/)
    expect(process.exitCode).toBeUndefined()
    await run('--only', 'types')
    expect(out.at(-1)).toMatch(/↳ npm install\n\n\[nuxt-backend\] check failed: types$/)
  })

  it('refuses a step it does not have', async () => {
    await run('--only', 'lint')
    expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toContain('--only takes types, tests, setup, not "lint"')
    expect(process.exitCode).toBe(2)
  })

  it('lists the first twenty failures and counts them all', () => {
    const step = failedStep('types', count => `${count} type errors`, Array.from({ length: 25 }, (_, index) => ({ code: 'type-error', message: String(index) })))
    expect(step.summary).toBe('25 type errors, the first 20 of them listed')
    expect(step.errors).toHaveLength(20)
  })
})
