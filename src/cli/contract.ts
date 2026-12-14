import { resolve } from 'node:path'
import type { ArgsDef, CommandDef } from 'citty'
import { detectAgent } from 'std-env'
import { packageVersion } from '../dirs'

// The contract a command keeps with whoever runs it, a coding agent above
// all: what it may change, what `--json` prints, and what each exit code
// means. Declared next to the command, shown at the end of its `--help`
// description, and read by the docs and their tests. No command prompts for
// input: every input is a flag, so an agent can run each one unattended.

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
   * reads only, and writes with `--fix`.
   */
  byFlag?: Readonly<Record<string, readonly SideEffect[]>>
  /** What `--json` puts on stdout: one JSON document. Progress goes to stderr. */
  json: string
  /** Each exit code and what it means. */
  exitCodes: Readonly<Record<number, string>>
}

/** Every command declared with a contract, by its path (`billing sync`). */
export const COMMAND_CONTRACTS = new Map<string, CommandContract>()

/** A contract's side effects on one line: `writes the dev deployment; --prod: writes production`. */
export function describeSideEffects(contract: CommandContract): string {
  const byFlag = Object.entries(contract.byFlag ?? {}).map(([flag, effects]) => `${flag}: ${effects.join(', ')}`)
  return [contract.sideEffects.join('; '), ...byFlag].join('; ')
}

/** A command with its contract: registered, and its side effects appended to its description. */
export function withContract<T extends ArgsDef>(path: string, contract: CommandContract, command: CommandDef<T>): CommandDef<T> {
  COMMAND_CONTRACTS.set(path, contract)
  const meta = (command.meta ?? {}) as { description?: string }
  return {
    ...command,
    meta: { ...meta, description: `${meta.description ?? ''} [${describeSideEffects(contract)}]`.trim() },
  }
}

/** End a command: its outcome as the one JSON document stdout holds under `--json`, and its exit code. */
export function finish(json: boolean, { exitCode, output }: { exitCode: number, output?: unknown }): void {
  if (json && output) console.log(JSON.stringify(output, null, 2))
  if (exitCode !== 0) process.exitCode = exitCode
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

/** `--cwd`, the project directory, on every command. */
export const cwdArg = {
  cwd: { type: 'string' as const, description: 'Project directory', default: '.' },
}

/** The project directory `--cwd` names, from where the command runs. */
export function projectRoot(args: { cwd: string }): string {
  return resolve(process.cwd(), args.cwd)
}

/** An error of the envelope: a stable `code` (a finding's id when a check raised it), what happened, one command that fixes it, and the page that explains it. */
export interface EnvelopeError {
  code: string
  message: string
  fix: string | null
  docs: string
}

/** What a command prints under `--json`, when it fails too: its result as `data`, with what failed and what to run next. */
export interface Envelope<Data> {
  /** The JSON Schema of the document, `data` included. */
  schema: string
  /** True exactly when the exit code is `0`. */
  ok: boolean
  command: string
  /** The installed package's version. */
  version: string
  dryRun: boolean
  /** The deployment the command acted on; `null` when it touches none. */
  deployment: { kind: string, id?: string } | null
  data: Data
  errors: EnvelopeError[]
  /** What to run next, in order. */
  next: string[]
}

/** Where the JSON Schema of a command's envelope is published: `env push` is `env-push.json`. */
export function schemaUrl(command: string): string {
  return `https://nuxt-backend.dev/schemas/${command.replaceAll(' ', '-')}.json`
}

/** A command's result in the envelope: `ok` exactly when it carries no error, the installed version, and its schema. */
export function envelope<Data>(command: string, { dryRun, deployment, data, errors = [], next = [] }: Pick<Envelope<Data>, 'dryRun' | 'deployment' | 'data'> & Partial<Pick<Envelope<Data>, 'errors' | 'next'>>): Envelope<Data> {
  return { schema: schemaUrl(command), ok: errors.length === 0, command, version: packageVersion(), dryRun, deployment, data, errors, next }
}
