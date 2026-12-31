// THE PACKAGE MANAGER A READER RUNS. The docs write every command the way
// npm spells it; the build turns each bash block it can convert into one that
// carries every other package manager's form too (shared/pm-blocks.ts),
// and the reader picks one in the header or the drawer
// (components/PmMenu.vue). What this file holds:
//
// - the converter: an npm-form command line to each package manager's, or
//   null when it cannot say with confidence (`convertLines`);
// - the storage key and the head script that sets `html[data-pm]` from it
//   before the first paint, so a prerendered page shows the reader's pick
//   with no flash (plugins/package-manager.ts);
// - the line the Markdown twins and llms.txt carry, since they stay npm.
//
// No Node imports: the client imports the constants, the build the rest.

/** Every package manager Nuxt's own CLI installs a module with (`nuxt module add --packageManager`), the ones we suggest first. */
export const PACKAGE_MANAGERS = ['pnpm', 'upm', 'npm', 'yarn', 'bun', 'deno', 'aube', 'nub'] as const

export type PackageManager = typeof PACKAGE_MANAGERS[number]

/** What the site shows a reader who has not picked one. app.css names it too, for a page without the head script. */
export const DEFAULT_PACKAGE_MANAGER = 'pnpm' satisfies PackageManager

/** A package manager the converter writes for: every one but npm, which the docs are written in. */
export type OtherPackageManager = Exclude<PackageManager, 'npm'>

export const OTHER_PACKAGE_MANAGERS = PACKAGE_MANAGERS.filter((pm): pm is OtherPackageManager => pm !== 'npm')

export const isPackageManager = (value: unknown): value is PackageManager => PACKAGE_MANAGERS.includes(value as PackageManager)

/** Where the reader's pick lives: localStorage only, no cookie, so pages prerender and cache as they are. */
export const PM_STORAGE_KEY = 'nuxt-backend-pm'

/**
 * Runs in the head, before the body paints: `html[data-pm]` from the
 * stored pick. CSS shows the matching variant of every block and presses the
 * matching key; without the attribute, `DEFAULT_PACKAGE_MANAGER`. Inline, so it reaches the head
 * through `useHead`, which nuxt-security gives a nonce (or a hash, on a
 * prerendered page).
 */
export const PM_HEAD_SCRIPT = `try{var p=localStorage.getItem(${JSON.stringify(PM_STORAGE_KEY)});if(${JSON.stringify(PACKAGE_MANAGERS)}.indexOf(p)>-1)document.documentElement.setAttribute('data-pm',p)}catch(e){}`

/** The tag a converted block takes (shared/pm-blocks.ts); components/PmCode.vue draws it. */
export const PM_TAG = 'pm-code'

/**
 * What runs a binary the app has installed (`npx nuxt-backend doctor`), per
 * manager: components/PmRun.vue letters it, and a command written with
 * `npx` is copied with it (`runWith`).
 */
export const RUNNERS: Record<PackageManager, string> = { npm: 'npx', pnpm: 'pnpm', yarn: 'yarn', bun: 'bunx', deno: 'deno x', aube: 'aubx', nub: 'nubx', upm: 'upx' }

/**
 * How a manager spells what the others spell differently: what fetches a
 * binary the app does not have, what runs a script (none: by its name alone,
 * unless the manager has a command of that name), and its flags for a dev
 * and for an exact dependency.
 */
const DIALECT: Record<OtherPackageManager, { fetch: string, run?: string, dev: string, exact: string }> = {
  pnpm: { fetch: 'pnpm dlx', dev: '-D', exact: '-E' },
  yarn: { fetch: 'yarn dlx', dev: '-D', exact: '-E' },
  bun: { fetch: 'bunx', run: 'bun run', dev: '-d', exact: '--exact' },
  deno: { fetch: 'deno x', run: 'deno task', dev: '-D', exact: '--save-exact' },
  aube: { fetch: 'aubx', run: 'aube run', dev: '-D', exact: '-E' },
  nub: { fetch: 'nubx', run: 'nub run', dev: '-D', exact: '-E' },
  upm: { fetch: 'upx', run: 'upm run', dev: '--dev', exact: '--exact' },
}

/** An `npx <installed binary> …` line as `pm` runs it. */
export const runWith = (pm: PackageManager, command: string): string => command.replace(/^npx/, RUNNERS[pm])

/** What the Markdown twins and llms.txt say once, since their commands stay npm. */
export const PM_NOTE = 'Commands use npm; use your project\'s package manager.'

/**
 * Binaries an app built on the package has installed: `npx` runs the local
 * copy, so the other managers run it too (`pnpm nuxt-backend`, `bunx
 * convex`), never `dlx`, which would download another version: Playwright
 * refuses to run beside a second copy of itself.
 */
const LOCAL_BINS = new Set(['nuxt-backend', 'convex', 'nuxi', 'nuxt', 'eslint', 'vitest', 'vue-tsc', 'playwright'])

/**
 * Commands pnpm and yarn answer themselves: a script of one of these names
 * runs as `pnpm run <name>`, never `pnpm <name>`.
 */
const BUILTINS = new Set([
  'add', 'audit', 'autoclean', 'bin', 'cache', 'check', 'ci', 'config', 'constraints', 'create', 'dedupe', 'deploy', 'dlx',
  'docs', 'doctor', 'env', 'exec', 'explain', 'fetch', 'generate-lock-entry', 'global', 'help', 'home', 'i', 'import',
  'info', 'init', 'install', 'install-test', 'it', 'licenses', 'link', 'list', 'ln', 'login', 'logout', 'ls', 'node',
  'npm', 'outdated', 'owner', 'pack', 'patch', 'patch-commit', 'patch-remove', 'plugin', 'prune', 'publish', 'rb',
  'rebuild', 'recursive', 'remove', 'repo', 'rm', 'root', 'run', 'search', 'self-update', 'server', 'set', 'setup',
  'stage', 'store', 'tag', 'team', 'un', 'uninstall', 'unlink', 'unplug', 'up', 'update', 'upgrade',
  'upgrade-interactive', 'version', 'view', 'why', 'workspace', 'workspaces',
])

const INSTALL = new Set(['install', 'i', 'in', 'ins', 'add'])
const UNINSTALL = new Set(['uninstall', 'un', 'remove', 'rm', 'r', 'unlink'])
const RUN = new Set(['run', 'run-script', 'rum', 'urn'])
const CREATE = new Set(['create', 'init', 'innit'])
/** npm's own shorthands for `npm run <name>`. */
const SCRIPT_SHORTHANDS = new Set(['test', 'start'])

/** `npm` or `npx` as a word of its own: not `pnpm`, not `npmjs`. */
const MENTIONS_NPM = /(?<![\w.-])np[mx](?![\w.])/

/** One word of a command line, where it sits in it. */
interface Word {
  text: string
  start: number
  end: number
  /** Whether part of it is quoted: a quoted `npm` is an argument, not a command. */
  quoted: boolean
}

/** A command between two operators (`|`, `&&`, `||`, `;`, `&`), as words. */
type Segment = Word[]

/** A shell's tokens: a quoted string (or one never closed), an escaped character, blanks, an operator, a comment's sign, or a run of plain characters. */
const TOKENS = /'[^']*(?:'|$)|"(?:\\.|[^"\\])*(?:"|\\?$)|\\.?|\s+|\|\|?|&&?|;;?|#|[^\s'"\\|&;#]+/g

/** Blanks and operators: what a word ends at. */
const ENDS_WORD = /^[\s|&;]/

/**
 * A line's code read the way a shell splits it: its commands (each a list of
 * words) and where its comment starts, if it has one.
 */
function lex(line: string): { segments: Segment[], comment: number } {
  const segments: Segment[] = [[]]
  let word: Word | undefined
  let comment = -1
  for (const { 0: token, index: at } of line.matchAll(TOKENS)) {
    if (token === '#' && !word) {
      comment = at
      break
    }
    if (ENDS_WORD.test(token)) {
      word = undefined
      if (token.trim()) segments.push([])
      continue
    }
    if (!word) segments.at(-1)!.push(word = { text: '', start: at, end: at, quoted: false })
    word.end = at + token.length
    word.text = line.slice(word.start, word.end)
    word.quoted ||= token[0] === '\'' || token[0] === '"'
  }
  return { segments, comment }
}

/** A leading `NAME=value`, which sets the environment of the command after it. */
const isAssignment = (word: Word) => /^[A-Z_]\w*=/i.test(word.text)

const isFlag = (text: string) => text.startsWith('-')

/** `name@version` or `@scope/name@version`: a package with a version. */
const PACKAGE = /^(?:@[^/@\s]+\/)?[^@\s]+(?:@(.+))?$/

/** The words npm's `install`/`uninstall` take, for `pm`, or null when one of them is not one this knows. */
function packageArguments(args: string[], pm: OtherPackageManager): string[] | null {
  const out: string[] = []
  for (const arg of args) {
    if (arg === '-D' || arg === '--save-dev') out.push(DIALECT[pm].dev)
    else if (arg === '-E' || arg === '--save-exact') out.push(DIALECT[pm].exact)
    else if (isFlag(arg)) return null
    // Deno adds from npm and from JSR, and from no address.
    else if (pm === 'deno') {
      if (arg.includes('://')) return null
      out.push(`npm:${arg}`)
    }
    else out.push(arg)
  }
  return out
}

/** `npm run <script> [-- args]` for `pm`, or null when the arguments are not a script and what it is passed. */
function runScript(script: string | undefined, rest: string[], pm: OtherPackageManager): string[] | null {
  if (!script || isFlag(script)) return null
  if (rest.length && rest[0] !== '--') return null
  const args = rest.slice(1)
  const { run } = DIALECT[pm]
  if (run) return [run, script, ...args]
  return BUILTINS.has(script) ? [pm, 'run', script, ...args] : [pm, script, ...args]
}

/**
 * An initializer's arguments as `bun create` takes them, or null. Bun
 * refuses a short flag it does not know instead of passing it on, so
 * `create-nuxt`'s `-t` is written out; any other has no long form known here.
 */
function bunCreateArguments(initializer: string, args: string[]): string[] | null {
  const written: string[] = []
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!
    if (!/^-[^-]/.test(arg)) written.push(arg)
    else if (arg === '-t' && /^nuxt(?:@|$)/.test(initializer) && args[at + 1]) written.push(`--template=${args[++at]}`)
    else return null
  }
  return written
}

/** `npm create <initializer> [-- flags]` for `pm`, or null. */
function createWith([initializer, ...more]: string[], pm: OtherPackageManager): string[] | null {
  const match = initializer && !isFlag(initializer) ? PACKAGE.exec(initializer) : null
  if (!initializer || !match) return null
  // upm hands `create` to npm itself.
  if (pm === 'upm') return ['upm', 'create', initializer, ...more]
  // npm needs `--` before the initializer's own flags; the others, all but
  // Deno, pass everything after the initializer straight through.
  const at = more.indexOf('--')
  const passed = at === -1 ? more : more.toSpliced(at, 1)
  if (pm === 'bun') {
    const flags = bunCreateArguments(initializer, passed)
    return flags && ['bun', 'create', initializer, ...flags]
  }
  // Deno takes one name, and hands on what stands after `--`, the directory too.
  if (pm === 'deno') return ['deno', 'create', `npm:${initializer}`, ...(passed.length ? ['--', ...passed] : [])]
  if (pm !== 'yarn') return [pm, 'create', initializer, ...passed]
  // `yarn create` takes no version: it always runs the latest.
  const version = match[1]
  if (version && version !== 'latest') return null
  return ['yarn', 'create', version ? initializer.slice(0, -(version.length + 1)) : initializer, ...passed]
}

/** `npm install [packages]` for `pm`, or null. */
function installWith(args: string[], pm: OtherPackageManager): string[] | null {
  const packages = packageArguments(args, pm)
  if (!packages) return null
  if (packages.some(arg => !isFlag(arg))) return [pm, 'add', ...packages]
  return packages.length ? null : [pm, 'install']
}

/** An `npm …` command's words for `pm`, or null. */
function convertNpm(args: string[], pm: OtherPackageManager): string[] | null {
  const [command, ...rest] = args
  if (!command) return null
  if (INSTALL.has(command)) return installWith(rest, pm)
  if (UNINSTALL.has(command)) {
    if (!rest.length || rest.some(isFlag)) return null
    return [pm, 'remove', ...rest]
  }
  if (RUN.has(command)) return runScript(rest[0], rest.slice(1), pm)
  if (SCRIPT_SHORTHANDS.has(command)) return runScript(command, rest, pm)
  if (CREATE.has(command)) return createWith(rest, pm)
  return null
}

/** An `npx …` command's words for `pm`, or null. */
function convertNpx(args: string[], pm: OtherPackageManager): string[] | null {
  const [bin, ...rest] = args
  if (!bin || isFlag(bin) || !PACKAGE.test(bin)) return null
  // Anything but the app's own npx downloads and runs: a version pinned, or a
  // tool the app does not depend on (`npx skills add …`).
  return [LOCAL_BINS.has(bin) ? RUNNERS[pm] : DIALECT[pm].fetch, bin, ...rest]
}

/** A change to a line: the words that stand from `start` to `end` instead. */
interface Edit { start: number, end: number, text: string }

/** What a command turns into for `pm`: its edit, `undefined` when it is not npm's, null when it cannot say. */
function convertSegment(segment: Segment, pm: OtherPackageManager): Edit | null | undefined {
  const at = segment.findIndex(word => !isAssignment(word))
  const command = segment[at]
  const runs = command && !command.quoted && (command.text === 'npm' || command.text === 'npx') ? command.text : undefined
  const args = runs ? segment.slice(at + 1) : segment
  // npm named anywhere else (quoted, after `--`, behind `then`) is a
  // command this cannot see the shape of.
  if (args.some(word => MENTIONS_NPM.test(word.text))) return null
  if (!command || !runs) return undefined
  const words = (runs === 'npm' ? convertNpm : convertNpx)(args.map(word => word.text), pm)
  return words && { start: command.start, end: segment.at(-1)!.end, text: words.join(' ') }
}

/** A line as it reads for `pm`, `changed` when a command in it did; null when it cannot say. */
function convertLine(line: string, pm: OtherPackageManager, continued: boolean): { text: string, changed: boolean } | null {
  const { segments, comment } = lex(line)
  const code = comment === -1 ? line : line.slice(0, comment)
  // A line that continues the one above it is that command's arguments.
  if (continued) return MENTIONS_NPM.test(code) ? null : { text: line, changed: false }
  const edits: Edit[] = []
  for (const segment of segments) {
    const edit = convertSegment(segment, pm)
    if (edit === null) return null
    if (edit) edits.push(edit)
  }
  let text = line
  for (const { start, end, text: replacement } of edits.reverse()) text = text.slice(0, start) + replacement + text.slice(end)
  return { text, changed: edits.length > 0 }
}

/** Whether a line's code ends with a backslash, which continues it on the next line. */
const continues = (line: string) => {
  const { comment } = lex(line)
  return comment === -1 && /\\$/.test(line.trimEnd())
}

/**
 * The lines of a bash block as `pm` runs them, one for one: comments, blank
 * lines and commands that are not npm's (`cd my-app`) as they are. Null when
 * a line names npm in a way this cannot convert with confidence, or when no
 * line runs npm at all: such a block is left as written.
 */
export function convertLines(lines: readonly string[], pm: PackageManager): string[] | null {
  if (pm === 'npm') return [...lines]
  const out: string[] = []
  let changed = false
  let continued = false
  for (const line of lines) {
    const converted = convertLine(line, pm, continued)
    if (!converted) return null
    out.push(converted.text)
    changed ||= converted.changed
    continued = continues(line)
  }
  return changed ? out : null
}

/** One npm-form command (or a block of them) for `pm`, or null when it cannot say with confidence. */
export function convertCommand(code: string, pm: PackageManager): string | null {
  return convertLines(code.split('\n'), pm)?.join('\n') ?? null
}

/**
 * A block for every other package manager, or null when it converts for none.
 * One that cannot run it (`yarn create` takes no version, Deno adds no
 * address) keeps npm's form, which works in every project.
 */
export function convertBlock(lines: readonly string[]): Record<OtherPackageManager, string[]> | null {
  const converted = OTHER_PACKAGE_MANAGERS.map(pm => [pm, convertLines(lines, pm)] as const)
  if (converted.every(([, block]) => !block)) return null
  return Object.fromEntries(converted.map(([pm, block]) => [pm, block ?? [...lines]])) as Record<OtherPackageManager, string[]>
}
