import { resolve } from 'node:path'
import { type ArgsDef, type CommandDef, parseArgs, type ParsedArgs } from 'citty'
import { detectAgent } from 'std-env'
import { computeDeployment, readEnvFiles } from '../deployment'
import { packageVersion } from '../dirs'
import { targetRefusal } from '../env-push'
import type { CapabilityDeployment } from '../convex/core/capabilities'
import { askOnTerminal } from './ask'
import { type EXIT_CODES, exitCodeOf, type Failure, failureOf, Interrupted, refusal } from './failure'

// The contract a command keeps with whoever runs it, a coding agent above
// all, and the one runner that keeps it: the global flags, the confirmation
// a write to production needs, the `--json` envelope and the exit code. A
// command declares what it may change, and returns its data and what failed.

/** Something running a command can change. */
export type SideEffect
  = | 'reads only'
    | 'writes project files'
    | 'writes the dev deployment'
    | 'writes a preview deployment'
    | 'writes project env defaults'
    | 'writes production'
    | 'writes provider accounts'

export interface CommandContract {
  /** Everything the command may change without the flags in `byFlag`; `reads only` alone when nothing. */
  sideEffects: readonly SideEffect[]
  /**
   * What the command changes instead with a flag, or flags, given: `doctor`
   * reads only, and writes with `--fix`. A key that ends in `--yes` writes
   * production, and the runner holds the command to it: without `--yes` the
   * other flags of the key ask at a terminal, and are refused anywhere else.
   */
  byFlag?: Readonly<Record<string, readonly SideEffect[]>>
  /** What `--yes` agrees to on production beyond the write itself, said in the question, the refusal and the flag's help: `the erased accounts are gone for good`. */
  confirms?: string
  /** What the envelope's `data` holds under `--json`; `null` for a command that runs until stopped and prints none. */
  data: string | null
  /** What an exit code means here, where the command says more than {@link EXIT_CODES}. */
  exitCodes?: Readonly<Partial<Record<keyof typeof EXIT_CODES, string>>>
}

/** Every command declared with a contract, by its path (`billing sync`). */
export const COMMAND_CONTRACTS = new Map<string, CommandContract>()

/** A contract's side effects on one line: `writes the dev deployment; --prod --yes: writes production`. */
export function describeSideEffects(contract: CommandContract): string {
  const byFlag = Object.entries(contract.byFlag ?? {}).map(([flag, effects]) => `${flag}: ${effects.join(', ')}`)
  return [contract.sideEffects.join('; '), ...byFlag].join('; ')
}

/** The flags the runner gives a command, described once: `--dry-run` where it writes, `--yes` where it writes production. */
const GLOBAL_ARGS = {
  'cwd': { type: 'string', description: 'Project directory', default: '.' },
  'dry-run': { type: 'boolean', description: 'Print the plan, and write nothing', default: false },
  'yes': { type: 'boolean', description: 'Confirm the write to production', default: false },
  'json': { type: 'boolean', description: 'Print one JSON document, the envelope; progress goes to stderr', default: false },
} as const satisfies ArgsDef

/** What a command's `run` is given. */
export interface CommandRun<T extends ArgsDef> {
  args: ParsedArgs<T & Omit<typeof GLOBAL_ARGS, keyof T>>
  rawArgs: readonly string[]
  /** The project directory `--cwd` names. */
  rootDir: string
  json: boolean
  dryRun: boolean
  /** A progress line: on stdout, or on stderr under `--json`, where stdout is one JSON document. */
  print: (line: string) => void
}

/** What a command's `run` returns; the runner makes the output and the exit code of it. */
export interface Outcome<Data> {
  data: Data | null
  /** What failed, or waits on a person. */
  errors?: readonly Failure[]
  /** What to run next, in order. */
  next?: readonly string[]
  /** The report a person reads, the failures in it: printed on stdout without `--json`, in place of one line per error. */
  lines?: readonly string[]
  /** The deployment acted on, where the flags do not say it: `null` for none. */
  deployment?: EnvelopeDeployment | null
  /** Whether nothing was written, when `--dry-run` is not what says it. */
  dryRun?: boolean
}

interface BackendCommand<T extends ArgsDef, Data> {
  meta: { name: string, description: string }
  args?: T
  /** String flags that may come without a value: `--preview`, `--force`. */
  bare?: readonly string[]
  /** Whether flags it does not declare go on to another program, as `dev`'s do to `nuxt dev`. */
  forwards?: boolean
  /** Whether its last positional takes every word after it too, as `access admit`'s addresses do. */
  variadic?: boolean
  run: (run: CommandRun<T>) => Promise<Outcome<Data> | undefined>
}

/**
 * A string flag given without a value — last, or followed by another flag —
 * as `--flag=`: the flag parser would otherwise take the next flag for its
 * value (`--preview --json`), or drop the bare flag altogether.
 */
export function bareFlags(rawArgs: readonly string[], flags: readonly string[]): string[] {
  return rawArgs.map((arg, index) => {
    const next = rawArgs[index + 1]
    return flags.includes(arg) && (next === undefined || next.startsWith('-')) ? `${arg}=` : arg
  })
}

/** The flags of a `byFlag` key: `--env production --yes` as `[['env', 'production'], ['yes', true]]`. */
function flagsOf(key: string): Array<[string, string | true]> {
  return key.split('--').filter(Boolean).map((part) => {
    const [name, value] = part.trim().split(' ')
    return [name!, value ?? true]
  })
}

/** The `byFlag` keys that write production, as the flags each takes beside `--yes`. */
function productionWrites(contract: CommandContract): Array<Array<[string, string | true]>> {
  return Object.keys(contract.byFlag ?? {}).map(flagsOf).filter(flags => flags.some(([name]) => name === 'yes')).map(flags => flags.filter(([name]) => name !== 'yes'))
}

/** What a run with these arguments may change: the effects of the `byFlag` key that names most of them, else the command's own. */
function effectsOf(contract: CommandContract, args: Record<string, unknown>): readonly SideEffect[] {
  const given = Object.entries(contract.byFlag ?? {})
    .map(([key, effects]) => ({ flags: flagsOf(key).filter(([name]) => name !== 'yes'), effects }))
    // A string flag may stand in a key without its value: `--preview`.
    .filter(({ flags }) => flags.every(([name, value]) => value === true ? args[name] === true || typeof args[name] === 'string' : args[name] === value))
    .sort((a, b) => b.flags.length - a.flags.length)
  return given[0]?.effects ?? contract.sideEffects
}

/**
 * Refuse a write to a deployment the flags do not name ({@link targetRefusal}):
 * a production write a deploy key moves elsewhere, and a dev one that would
 * not land on a dev deployment. A command that runs until stopped checks
 * before its own writes.
 */
async function refuseTarget(rootDir: string, contract: CommandContract, args: Record<string, unknown>): Promise<void> {
  const effects = effectsOf(contract, args)
  const prod = effects.includes('writes production')
  // `deploy` alone writes either: `--build` goes by the deploy key, and checks it.
  if (contract.data === null || (prod ? effects.includes('writes a preview deployment') : !effects.includes('writes the dev deployment'))) return
  await holdTarget(rootDir, prod, !prod && productionWrites(contract).length > 0 ? ' For production, run it with --prod --yes.' : '')
}

/** Throw the {@link targetRefusal} there is: for a write, and for a command that reads production with `--prod`. */
export async function holdTarget(rootDir: string, prod: boolean, hint = ''): Promise<void> {
  const refused = await targetRefusal(rootDir, prod)
  if (refused) throw refusal(refused + hint)
}

/** Whether the command can write anything: such a command has a `--dry-run`. */
function writes(contract: CommandContract): boolean {
  return contract.data !== null && [contract.sideEffects, ...Object.values(contract.byFlag ?? {})].flat().some(effect => effect !== 'reads only')
}

/** The flags a command takes: the runner's, then its own, which may describe one of the runner's better. */
function argsOf(contract: CommandContract, own: ArgsDef = {}): ArgsDef {
  return {
    cwd: GLOBAL_ARGS.cwd,
    ...own,
    ...writes(contract) ? { 'dry-run': own['dry-run'] ?? GLOBAL_ARGS['dry-run'] } : {},
    ...productionWrites(contract).length > 0 ? { yes: own.yes ?? (contract.confirms ? { ...GLOBAL_ARGS.yes, description: `${GLOBAL_ARGS.yes.description}: ${contract.confirms}` } : GLOBAL_ARGS.yes) } : {},
    ...contract.data !== null ? { json: GLOBAL_ARGS.json } : {},
  }
}

const kebab = (name: string): string => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)

/** Refuse a flag the command does not have: a typo changes what a command does without a word. */
function refuseUnknownFlags(args: Record<string, unknown>, declared: ArgsDef): void {
  // `--yes` is fine anywhere: a command with nothing to confirm has nothing to ask.
  const known = new Set(['_', 'yes', ...Object.keys(declared)])
  const unknown = [...new Set(Object.keys(args).map(kebab))].filter(name => !known.has(name))
  if (unknown.length > 0) throw refusal(`unknown ${unknown.length === 1 ? 'flag' : 'flags'} ${unknown.map(name => `--${name}`).join(', ')}.`, { code: 'unknown-flag' })
}

/**
 * Refuse what the parser takes and no command reads: a word past the ones
 * the command declares, and whatever stands after `--`, where a flag is a
 * word (`deploy -- --dry-run` would deploy). So is a string flag that took
 * the flag after it for its value (`--adopt --dry-run`). A flag is named
 * without its value and a word is not quoted: either may be a key.
 */
function refuseStrayArgs(args: Record<string, unknown> & { _: string[] }, declared: ArgsDef, variadic = false): void {
  const refuse = (message: string) => {
    throw refusal(message, { code: 'usage' })
  }
  const swallowed = Object.keys(declared).find((name) => {
    const value = args[name]
    return declared[name]!.type === 'string' && typeof value === 'string' && value.startsWith('--')
  })
  if (swallowed) refuse(`--${swallowed} needs a value, and a flag follows it.`)
  const words = args._
  const flags = words.filter(word => word.startsWith('-')).map(word => word.split('=')[0]!)
  if (flags.length > 0) refuse(`${flags.join(', ')} ${flags.length === 1 ? 'stands' : 'stand'} after --, where a flag does nothing: leave the -- out.`)
  const takes = Object.values(declared).filter(arg => arg.type === 'positional').length
  const extra = words.length - takes
  if (extra > 0 && !variadic) refuse(`it was given ${extra === 1 ? 'one argument' : `${extra} arguments`} it does not take${takes > 0 ? `, past the ${takes === 1 ? 'one' : takes} it does` : ''}. A flag starts with --.`)
}

/**
 * Confirm a write to production: `--yes`, or a person's yes at a terminal.
 * Anywhere else it is refused, with the command to run. `confirms` is the
 * contract's: what is agreed to, where that is more than the write itself.
 */
async function confirmProduction({ yes, json, command, confirms }: { yes: boolean, json: boolean, command: string, confirms?: string }): Promise<void> {
  if (yes) return
  const said = confirms ? ` ${confirms[0]!.toUpperCase()}${confirms.slice(1)}.` : ''
  if (!json && canPrompt() && /^y(?:es)?$/i.test(await askOnTerminal(`[nuxt-backend] This writes production.${said} Continue? (y/N) `))) return
  throw refusal(`it writes production, which takes --yes: add it to confirm, or --dry-run to see the plan.${said}`, { code: 'unconfirmed', fix: `${command} --yes` })
}

/** The path of what no command ends itself: an unknown command, a group without its subcommand. */
export const CLI = 'nuxt-backend'

/** A flag and its value as a person typed them, safe to paste back into a shell. */
export function quoted(arg: string, platform: NodeJS.Platform = process.platform): string {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg
  // Double quotes on Windows: `cmd` reads a single one as part of the word.
  return platform === 'win32' ? `"${arg.replaceAll('"', '\\"')}"` : `'${arg.replaceAll('\'', '\'\\\'\'')}'`
}

/** The command as it was run, to run again with a flag more. */
const asRun = (path: string, rawArgs: readonly string[]): string => ['npx nuxt-backend', path, ...rawArgs.map(arg => quoted(arg))].join(' ')

/** Print a failure for a person: what happened, then the one command that fixes it. */
function printFailure(path: string, failure: Failure): void {
  console.error(`${path === CLI ? `[${CLI}]` : `[${CLI}] ${path}`}${failure.kind === 'refused' ? ' refused' : ''}: ${failure.message}`)
  if (failure.fix) console.error(`  ↳ ${failure.fix}`)
}

/** End a command: the envelope or its lines, and the exit code its failures come to. */
export function report<Data>(path: string, outcome: Outcome<Data>, { json, dryRun = false, deployment = null }: { json: boolean, dryRun?: boolean, deployment?: EnvelopeDeployment | null }): void {
  const errors = outcome.errors ?? []
  if (json) {
    console.log(JSON.stringify(envelope(path, { deployment, dryRun, ...outcome }), null, 2))
  }
  else {
    if (outcome.lines) console.log(outcome.lines.join('\n'))
    else {
      for (const failure of errors) printFailure(path, failure)
      if (outcome.next?.length) console.log(`Next: ${outcome.next.join(', then ')}`)
    }
  }
  const exitCode = exitCodeOf(errors)
  if (exitCode !== 0) process.exitCode = exitCode
}

/**
 * A command under its contract: registered, its side effects appended to
 * its description, and its `run` held to the rules every command keeps. An
 * unknown flag or a stray argument is refused, and so is a deployment the
 * flags do not name; a write to production is confirmed, and what the run returns, or throws,
 * becomes the output and the exit code.
 */
export function withContract<const T extends ArgsDef, Data>(path: string, contract: CommandContract, command: BackendCommand<T, Data>): CommandDef<ArgsDef> {
  COMMAND_CONTRACTS.set(path, contract)
  const declared = argsOf(contract, command.args)
  return {
    meta: { ...command.meta, description: `${command.meta.description} [${describeSideEffects(contract)}]` },
    args: declared,
    run: async (context) => {
      const args = (command.bare ? parseArgs(bareFlags(context.rawArgs, command.bare), declared) : context.args) as CommandRun<T>['args'] & Record<string, unknown>
      const rootDir = resolve(process.cwd(), String(args.cwd))
      const json = args.json === true
      const dryRun = args['dry-run'] === true
      const end = (outcome: Outcome<Data>) => report(path, outcome, { json, dryRun, deployment: 'prod' in declared ? deploymentOf(rootDir, args.prod === true) : null })
      try {
        if (!command.forwards) {
          refuseUnknownFlags(args, declared)
          refuseStrayArgs(args, declared, command.variadic)
        }
        await refuseTarget(rootDir, contract, args)
        if (!dryRun && productionWrites(contract).some(flags => flags.every(([name, value]) => args[name] === value))) await confirmProduction({ yes: args.yes === true, json, command: asRun(path, context.rawArgs), confirms: contract.confirms })
        const outcome = await command.run({ args, rawArgs: context.rawArgs, rootDir, json, dryRun, print: progress(json) })
        if (outcome) end(outcome)
      }
      catch (error) {
        if (error instanceof Interrupted) {
          process.exitCode = 130
          return
        }
        const failure = failureOf(error)
        // A failure nobody named keeps its stack, for a bug report.
        if (failure.code === 'failed' && error instanceof Error && error.stack) console.error(error.stack)
        end({ data: null, errors: [failure] })
      }
    },
  }
}

/** Where a command's progress lines go: stderr under `--json`, so stdout stays one JSON document. */
export function progress(json: boolean): (line: string) => void {
  return json ? line => console.error(line) : line => console.log(line)
}

/** Whether CI runs this: the `CI` variable every CI service sets, read when asked. */
function underCi(): boolean {
  const value = process.env.CI
  return Boolean(value) && value !== 'false' && value !== '0'
}

/**
 * Whether a person is there to answer: a terminal on stdin, not CI and not
 * a coding agent (`std-env`'s `detectAgent`). Where nobody is, no command
 * prompts and `--yes` is implied, except for a write to production, which
 * needs `--prod --yes` spelled out. `--json` changes neither: a command
 * under it asks nothing, and without `--yes` makes no change a person
 * would have confirmed.
 */
export function canPrompt(): boolean {
  return Boolean(process.stdin.isTTY) && !underCi() && !detectAgent().name
}

/** A command, or a promise or loader of one, as citty takes a subcommand. */
type Resolvable<T> = T | Promise<T> | (() => T) | (() => Promise<T>)

/**
 * The command tree with every lazy subcommand loaded: what the docs scripts
 * and the tests walk. Loading a command registers its contract.
 */
export async function loadCommandTree(command: Resolvable<CommandDef<ArgsDef>>): Promise<CommandDef<ArgsDef>> {
  const resolved = typeof command === 'function' ? await command() : await command
  const subCommands = typeof resolved.subCommands === 'function' ? await resolved.subCommands() : await resolved.subCommands
  if (!subCommands) return resolved
  const loaded = await Promise.all(Object.entries(subCommands).map(async ([name, sub]) => [name, await loadCommandTree(sub as Resolvable<CommandDef<ArgsDef>>)] as const))
  return { ...resolved, subCommands: Object.fromEntries(loaded) }
}

/** An error of the envelope: a stable `code` (a finding's id when a check raised it), what happened, one command that fixes it, and the page that explains it. */
export interface EnvelopeError {
  /** Stable: a finding's id when a check raised it. */
  code: string
  /** What happened; its wording may change. */
  message: string
  /** One command to run, or what to set; `null` when nothing the package knows fixes it. */
  fix: string | null
  /** The page that explains it. */
  docs: string
}

/** The deployment a command acted on. */
export interface EnvelopeDeployment {
  /** `none` when no deployment is configured. */
  kind: CapabilityDeployment
  /** `CONVEX_DEPLOYMENT`'s value, when `.env.local` names it. */
  id?: string
}

/** What a command prints under `--json`, when it fails too: its result as `data`, with what failed and what to run next. */
export interface Envelope<Data> {
  /** The URL of the document's JSON Schema, `data` included. */
  schema: string
  /** True exactly when the exit code is `0`: nothing in `errors`. */
  ok: boolean
  /** The command that printed it. */
  command: string
  /** The installed package's version. */
  version: string
  /** Whether the command wrote nothing because it was asked not to. */
  dryRun: boolean
  /** The deployment the command acted on; `null` when it touches none. */
  deployment: EnvelopeDeployment | null
  /** The command's own result; `null` when it did not run. */
  data: Data
  /** What failed, or waits on a person. */
  errors: EnvelopeError[]
  /** What to run next, in order. */
  next: string[]
}

/** The deployment `.env.local` names, or production, as the envelope carries it. */
export function deploymentOf(rootDir: string, prod = false): EnvelopeDeployment {
  if (prod) return { kind: 'production' }
  const { kind, id } = computeDeployment(rootDir, { ...readEnvFiles(rootDir), ...process.env })
  return { kind, ...(id ? { id } : {}) }
}

/** A command's path as a file name and an anchor: `env push` is `env-push`. */
const slug = (command: string): string => command.replaceAll(' ', '-')

/** Where the JSON Schema of a command's envelope is published: `env push` is `env-push.json`. */
export function schemaUrl(command: string): string {
  return `https://nuxt-backend.dev/schemas/${slug(command)}.json`
}

/** A command's outcome in the envelope: `ok` exactly when it carries no error, the installed version, and its schema. */
export function envelope<Data>(command: string, { dryRun = false, deployment = null, data, errors = [], next = [] }: Omit<Outcome<unknown>, 'data' | 'lines'> & { data: Data }): Envelope<Data> {
  return {
    schema: schemaUrl(command),
    ok: errors.length === 0,
    command,
    version: packageVersion(),
    dryRun,
    deployment,
    data,
    errors: errors.map(({ code, message, fix = null, docs }) => ({ code, message, fix, docs: docs ?? `https://nuxt-backend.dev/docs/reference/cli${command === CLI ? '' : `#${slug(command)}`}` })),
    next: [...next],
  }
}
