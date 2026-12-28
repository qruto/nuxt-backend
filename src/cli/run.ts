import { stripVTControlCharacters } from 'node:util'
import { type ArgsDef, type CommandDef, renderUsage, runCommand, runMain } from 'citty'
import { CLI, COMMAND_CONTRACTS, quoted, report } from './contract'
import { refusal } from './failure'
import { main, removedCommand } from './main'

/** The command a line names, as far as it names one, with its parent, its path and the flags written before its last word: what a usage error is about. */
async function commandAt(rawArgs: readonly string[]): Promise<{ command: CommandDef<ArgsDef>, parent?: CommandDef<ArgsDef>, path: string[], early: string[] }> {
  const path: string[] = []
  const flags: string[] = []
  let early: string[] = []
  let command = main as CommandDef<ArgsDef>
  let parent: CommandDef<ArgsDef> | undefined
  for (const word of rawArgs) {
    if (word.startsWith('-')) {
      flags.push(word)
      continue
    }
    const subCommands = (command.subCommands ?? {}) as Record<string, CommandDef<ArgsDef> | (() => Promise<CommandDef<ArgsDef>>)>
    if (!Object.hasOwn(subCommands, word)) break
    const found = subCommands[word]!
    parent = command
    command = typeof found === 'function' ? await found() : found
    path.push(word)
    early = [...flags]
  }
  return { command, ...(parent ? { parent } : {}), path, early }
}

/**
 * Run the CLI on one command line. Each command ends itself, through its
 * contract's runner (./contract); what never reaches one ends here: a
 * command nobody has, or one a release took away, and an input it misses.
 * So does a flag written before the command, which citty drops without a
 * word: `--dry-run deploy` would deploy.
 */
export async function runCli(rawArgs: string[]): Promise<void> {
  if (rawArgs.includes('--help') || rawArgs.includes('-h') || (rawArgs.length === 1 && rawArgs[0] === '--version')) return runMain(main, { rawArgs })
  const json = rawArgs.includes('--json')
  const removed = removedCommand(rawArgs)
  if (removed) return report(CLI, { data: null, errors: [refusal(removed, { code: 'removed-command' }).failure] }, { json })
  const { early, path: words } = await commandAt(rawArgs)
  if (early.length > 0) {
    // Named without their values: one may be a key.
    const names = early.map(flag => flag.split('=')[0]!)
    const rest = rawArgs.slice(words.length + early.length)
    const command = words.join(' ')
    const fix = `npx nuxt-backend ${[...words, ...names, ...rest].map(arg => quoted(arg)).join(' ')}`
    return report(command, { data: null, errors: [refusal(`${names.join(' ')} stands before the command, where it does nothing: write it after.`, { code: 'unknown-flag', ...(names.every((name, index) => name === early[index]) ? { fix } : {}) }).failure] }, { json })
  }
  try {
    await runCommand(main, { rawArgs })
  }
  catch (error) {
    if (!(error instanceof Error) || error.name !== 'CLIError') throw error
    const { command, parent, path } = await commandAt(rawArgs)
    if (!json) console.error(`${await renderUsage(command, parent)}\n`)
    const named = path.join(' ')
    report(COMMAND_CONTRACTS.has(named) ? named : CLI, { data: null, errors: [refusal(stripVTControlCharacters(error.message), { code: 'usage' }).failure] }, { json })
  }
}
