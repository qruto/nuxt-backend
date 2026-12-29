import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from 'citty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askOnTerminal } from '../../src/cli/ask'
import { canPrompt, type Envelope, type Outcome, quoted, withContract } from '../../src/cli/contract'
import { CommandFailure, type Failure, failureOf, Interrupted, refusal } from '../../src/cli/failure'
import { runCli } from '../../src/cli/run'
import { ConvexCliError } from '#hub/convex-cli'
import { asPerson } from '../helpers/person'

// The one runner behind every command: the exit code its failures come to,
// the envelope under `--json`, the flags it refuses, and the yes a write to
// production takes. Each command's own tests hold what it does.

vi.mock('../../src/cli/ask', () => ({ askOnTerminal: vi.fn(async () => '') }))

let rootDir: string
let stdout: string[]
let stderr: string[]

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'cli-runner-'))
  writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\n')
  for (const name of ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT']) vi.stubEnv(name, undefined)
  vi.mocked(askOnTerminal).mockReset().mockResolvedValue('')
  stdout = []
  stderr = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void stdout.push(args.map(String).join(' ')))
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void stderr.push(args.map(String).join(' ')))
  process.exitCode = undefined
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

/** Stand at a terminal, or not. */
const atTerminal = (isTTY: boolean) => vi.spyOn(process, 'stdin', 'get').mockReturnValue({ isTTY } as typeof process.stdin)

/** A command that writes the dev deployment, or production with `--prod`, and ends as `ending` says. */
function sample(ending: () => Outcome<{ done: number }> | undefined = () => ({ data: { done: 1 } })) {
  const run = vi.fn(async () => ending())
  const command = withContract('sample', {
    sideEffects: ['writes the dev deployment'],
    byFlag: { '--prod --yes': ['writes production'] },
    confirms: 'the old rows go for good',
    data: '`{ done }`',
  }, {
    meta: { name: 'sample', description: 'A command' },
    args: { prod: { type: 'boolean', description: 'Write production', default: false }, label: { type: 'string', description: 'A label' } },
    run,
  })
  return { run, start: (...args: string[]) => runCommand(command, { rawArgs: args.includes('--') ? ['--cwd', rootDir, ...args] : [...args, '--cwd', rootDir] }) }
}

const printed = () => JSON.parse(stdout.join('\n')) as Envelope<{ done: number } | null>
const throwing = (error: unknown) => (): never => {
  throw error
}

describe('the exit code', () => {
  const failure = (kind?: Failure['kind']): Failure => ({ code: 'sample', message: 'It did not work.', ...(kind ? { kind } : {}) })

  it.each<[string, undefined | 1 | 2 | 3 | 4 | 130, () => Outcome<{ done: number }> | undefined]>([
    ['done', undefined, () => ({ data: { done: 1 } })],
    ['a run that printed its own output', undefined, () => undefined],
    ['a check that failed', 1, () => ({ data: { done: 0 }, errors: [failure()] })],
    ['an error nobody named', 1, throwing(new Error('undefined is not a function'))],
    ['a refusal', 2, throwing(refusal('not like this.'))],
    ['a key only a person has', 3, () => ({ data: { done: 0 }, errors: [failure('person')] })],
    ['a Convex login', 3, throwing(new ConvexCliError('convex run exited with code 1', { code: 1, signal: null, timedOut: false, stderrTail: 'Not Authorized: run npx convex login' }))],
    ['a deployment that timed out', 4, throwing(new ConvexCliError('convex run timed out', { code: null, signal: 'SIGTERM', timedOut: true, stderrTail: '' }))],
    ['a provider that did not answer', 4, throwing(new TypeError('fetch failed'))],
    ['Ctrl-C at a question', 130, throwing(new Interrupted())],
    // The worst of several decides: what a second run cannot fix comes before what it can.
    ['a failure beside a key to set', 1, () => ({ data: null, errors: [failure('person'), failure()] })],
    ['a silence beside a key to set', 4, () => ({ data: null, errors: [failure('person'), failure('unanswered')] })],
  ])('of %s is %s', async (_name, code, ending) => {
    await sample(ending).start()
    expect(process.exitCode).toBe(code)
  })

  it('reads a provider\'s status over the words it quotes', () => {
    const answered = (statusCode: number) => failureOf(Object.assign(new Error('HTTP error: the card network timed out'), { statusCode })).kind
    expect(answered(422)).toBeUndefined()
    expect([0, 408, 429, 500, 503].map(answered)).toEqual(Array.from({ length: 5 }, () => 'unanswered'))
  })
})

describe('--json', () => {
  it('prints one envelope on success', async () => {
    await sample(() => ({ data: { done: 1 }, next: ['npx nuxt-backend doctor'], lines: ['Done.'] })).start('--json')
    expect(printed()).toEqual({
      schema: 'https://nuxt-backend.dev/schemas/sample.json',
      ok: true,
      command: 'sample',
      version: expect.stringMatching(/^\d/),
      dryRun: false,
      deployment: { kind: 'cloud-dev', id: 'dev:happy-otter-123' },
      data: { done: 1 },
      errors: [],
      next: ['npx nuxt-backend doctor'],
    })
    expect(stderr).toEqual([])
  })

  it('prints one on failure too, with what is missing from an error filled in', async () => {
    await sample(throwing(new CommandFailure({ code: 'no-key', message: 'the key is not set.', kind: 'person' }))).start('--json')
    expect(printed()).toMatchObject({
      ok: false,
      data: null,
      errors: [{ code: 'no-key', message: 'the key is not set.', fix: null, docs: 'https://nuxt-backend.dev/docs/reference/cli#sample' }],
      next: [],
    })
    expect(printed().errors[0]).not.toHaveProperty('kind')
    expect(process.exitCode).toBe(3)
  })

  it('keeps the stack of an error nobody named on stderr, for a bug report', async () => {
    await sample(throwing(new Error('undefined is not a function'))).start('--json')
    expect(printed().errors).toMatchObject([{ code: 'failed', message: 'undefined is not a function' }])
    expect(stderr.join('\n')).toContain('cli-runner.test.ts')
  })

  it('without it, says the failure and its fix on stderr, and what to run next on stdout', async () => {
    await sample(() => ({ data: { done: 0 }, errors: [{ code: 'no-key', message: 'the key is not set.', fix: 'npx nuxt-backend open email' }], next: ['npx nuxt-backend env push', 'npx nuxt-backend email sync'] })).start()
    expect(stderr).toEqual(['[nuxt-backend] sample: the key is not set.', '  ↳ npx nuxt-backend open email'])
    expect(stdout).toEqual(['Next: npx nuxt-backend env push, then npx nuxt-backend email sync'])
  })
})

describe('a flag the command does not have', () => {
  it.each([[['--porduction'], '--porduction'], [['--dryrun', '--quiet'], '--dryrun, --quiet']])('%j is refused before it runs', async (flags, named) => {
    const { run, start } = sample()
    await start(...flags, '--json')
    expect(printed().errors).toMatchObject([{ code: 'unknown-flag', message: expect.stringContaining(`${named}.`) }])
    expect(process.exitCode).toBe(2)
    expect(run).not.toHaveBeenCalled()
  })
})

describe('an argument the command would not read', () => {
  it.each([
    ['a flag after `--`', ['--', '--dry-run'], '--dry-run stands after --'],
    ['flags after `--`, one with a value', ['--prod', '--', '--dry-run', '--key=made-up'], '--dry-run, --key stand after --'],
    ['a word', ['dry-run'], 'one argument'],
    ['words', ['made-up', 'made-up-too'], '2 arguments'],
    ['a flag taken for another\'s value', ['--label', '--dry-run'], '--label needs a value'],
  ])('%s is refused before the command runs, and no value is quoted', async (_name, args, said) => {
    const { run, start } = sample()
    // `--` ends the flags: `--cwd` and `--json` go before.
    await start('--json', '--yes', ...args)
    expect(printed().errors).toMatchObject([{ code: 'usage', message: expect.stringContaining(said) }])
    expect(stdout.join('')).not.toContain('made-up')
    expect(process.exitCode).toBe(2)
    expect(run).not.toHaveBeenCalled()
  })

  it('is no reason to refuse a `--` with nothing after it, or a flag with an empty value', async () => {
    const { run, start } = sample()
    await start('--label=', '--')
    await start('--label', 'a - b')
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('counts the words a command declares, and takes any number where it says so', async () => {
    const taking = (variadic: boolean) => {
      const run = vi.fn(async () => ({ data: {} }))
      const command = withContract('sample', { sideEffects: ['reads only'], data: '`{}`' }, { meta: { name: 'sample', description: 'A command' }, args: { name: { type: 'positional', description: 'A name' } }, variadic, run })
      return { run, start: (...rawArgs: string[]) => runCommand(command, { rawArgs }) }
    }
    const one = taking(false)
    await one.start('a')
    expect(one.run).toHaveBeenCalledOnce()
    await one.start('a', 'b')
    await one.start('--', '--dry-run')
    expect(one.run).toHaveBeenCalledOnce()
    const many = taking(true)
    await many.start('a', 'b', 'c')
    expect(many.run).toHaveBeenCalledOnce()
    await many.start('a', '--', '--dry-run')
    expect(many.run).toHaveBeenCalledOnce()
  })
})

describe('a write to production', () => {
  it('runs with --prod --yes, and reads with --dry-run alone', async () => {
    for (const flags of [['--prod', '--yes'], ['--prod', '--dry-run']]) {
      const { run, start } = sample()
      await start(...flags)
      expect(run, flags.join(' ')).toHaveBeenCalledOnce()
    }
    expect(askOnTerminal).not.toHaveBeenCalled()
    expect(process.exitCode).toBeUndefined()
  })

  it.each<[string, () => void, string[]]>([
    ['without a terminal', () => {
      asPerson()
      atTerminal(false)
    }, []],
    ['in CI', () => {
      asPerson()
      vi.stubEnv('CI', 'true')
      atTerminal(true)
    }, []],
    ['under a coding agent', () => {
      asPerson()
      vi.stubEnv('CLAUDECODE', '1')
      atTerminal(true)
    }, []],
    ['under --json at a terminal', () => {
      asPerson()
      atTerminal(true)
    }, ['--json']],
  ])('%s is refused without --yes, naming the command that confirms it', async (_where, stand, flags) => {
    stand()
    const { run, start } = sample()
    await start('--prod', ...flags)
    const said = [...stdout, ...stderr].join('\n')
    expect(said).toContain('it writes production, which takes --yes')
    expect(said).toContain('The old rows go for good.')
    const again = flags.length ? printed().errors[0]!.fix : said
    expect(again).toContain(`npx nuxt-backend sample --prod ${flags.length ? '--json ' : ''}--cwd ${quoted(rootDir)} --yes`)
    expect(process.exitCode).toBe(2)
    expect(askOnTerminal).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  it('names the command as its shell takes it back', () => {
    expect(quoted('--prod', 'win32')).toBe('--prod')
    // `cmd` takes double quotes alone, PowerShell and a POSIX shell either.
    expect(quoted('C:\\my app', 'win32')).toBe('"C:\\my app"')
    expect(quoted('my app', 'linux')).toBe(`'my app'`)
    expect(quoted(`Ada's app`, 'darwin')).toBe(`'Ada'\\''s app'`)
  })

  it('asks a person at a terminal, and takes only a yes', async () => {
    asPerson()
    atTerminal(true)
    for (const [answer, runs] of [['y', true], ['YES', true], ['', false], ['n', false], ['yep', false]] as const) {
      process.exitCode = undefined
      vi.mocked(askOnTerminal).mockResolvedValueOnce(answer)
      const { run, start } = sample()
      await start('--prod')
      expect(run.mock.calls.length, answer).toBe(runs ? 1 : 0)
      expect(process.exitCode, answer).toBe(runs ? undefined : 2)
    }
    expect(askOnTerminal).toHaveBeenCalledWith('[nuxt-backend] This writes production. The old rows go for good. Continue? (y/N) ')
  })

  it('ends as interrupted on Ctrl-C at the question', async () => {
    asPerson()
    atTerminal(true)
    vi.mocked(askOnTerminal).mockRejectedValueOnce(new Interrupted())
    const { run, start } = sample()
    await start('--prod')
    expect(process.exitCode).toBe(130)
    expect(run).not.toHaveBeenCalled()
  })
})

describe('whether a person is there to ask', () => {
  it('takes a terminal, no CI and no coding agent', () => {
    asPerson()
    const terminal = atTerminal(true)
    expect(canPrompt()).toBe(true)
    vi.stubEnv('CI', 'false')
    expect(canPrompt()).toBe(true)
    vi.stubEnv('CI', '1')
    expect(canPrompt()).toBe(false)
    vi.stubEnv('CI', '')
    vi.stubEnv('CLAUDECODE', '1')
    expect(canPrompt()).toBe(false)
    vi.stubEnv('CLAUDECODE', undefined)
    terminal.mockReturnValue({ isTTY: undefined } as unknown as typeof process.stdin)
    expect(canPrompt()).toBe(false)
  })
})

describe('a line no command takes', () => {
  it.each([
    ['an unknown command', ['lunch'], 'nuxt-backend', 'usage', 'lunch'],
    ['a group without its command', ['billing'], 'nuxt-backend', 'usage', 'No command'],
    ['a command without its input', ['add'], 'add', 'usage', 'CAPABILITY'],
    ['a command a release took away', ['status'], 'nuxt-backend', 'removed-command', 'npx nuxt-backend doctor'],
  ])('%s is usage: exit 2, in the envelope under --json', async (_name, args, command, code, message) => {
    await runCli([...args, '--json'])
    expect(printed()).toMatchObject({ ok: false, command, data: null, errors: [{ code, message: expect.stringContaining(message), docs: `https://nuxt-backend.dev/docs/reference/cli${command === 'add' ? '#add' : ''}` }] })
    // No color codes in the document.
    expect(stdout.join('')).not.toContain('\\u001b')
    expect(process.exitCode).toBe(2)
  })

  // citty reads the flags after the command only: `--dry-run deploy` deployed.
  it.each([
    ['a flag', ['--dry-run', 'deploy', '--json'], 'deploy', 'npx nuxt-backend deploy --dry-run --json'],
    ['several', ['--prod', '--dry-run', 'billing', 'sync', '--json'], 'billing sync', 'npx nuxt-backend billing sync --prod --dry-run --json'],
    ['one inside a group', ['billing', '--dry-run', 'sync', '--json'], 'billing sync', 'npx nuxt-backend billing sync --dry-run --json'],
    ['one with a value, named without it', ['--access-token=made-up', 'billing', 'sync', '--json'], 'billing sync', undefined],
  ])('%s written before the command runs nothing, and says where it goes', async (_name, args, command, fix) => {
    await runCli(args)
    expect(printed()).toMatchObject({ ok: false, command, data: null, errors: [{ code: 'unknown-flag', ...(fix ? { fix } : {}) }] })
    expect(stdout.join('')).not.toContain('made-up')
    expect(process.exitCode).toBe(2)
  })

  it('takes `--json` and `--cwd` in any place after the command', async () => {
    await runCli(['add', '--json'])
    expect(printed()).toMatchObject({ command: 'add', errors: [{ code: 'usage' }] })
  })

  it('shows the usage to a person', async () => {
    await runCli(['billing'])
    expect(stderr.join('\n')).toContain('resync')
    expect(stdout).toEqual([])
    expect(process.exitCode).toBe(2)
  })
})
