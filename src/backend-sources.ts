/**
 * The source files of an app's functions directory, and what their text
 * alone tells the CLI: whether the app streams, which decides a mount of
 * `convex.config.ts`.
 */
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { resolveFunctionsDir } from './functions-dir'
import { readTextIfPresent } from './source-text'

/** Every source file under `dir`, generated code and dependencies aside. */
export function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '_generated' || entry.name === 'node_modules' || entry.name.startsWith('.')) return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.isFile() && /\.[cm]?[jt]s$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

/** `code` with its comments blanked out; strings and template literals stay as written. */
export const withoutComments = (code: string) =>
  code.replace(/(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, match => match.startsWith('/') ? ' ' : match)

/**
 * The ways the code may write `ai.<call>` where it defines something. The AI
 * SDK's `agent.stream({ prompt })` and its `{ stream }` results are none of
 * these, and neither is a provider SDK's own `chat({ … })`.
 */
const aiForms = (call: string) => [
  // `ai.stream`, `backend.ai.stream`: called, or kept under another name.
  new RegExp(`\\bai\\s*\\.\\s*${call}\\b(?!\\s*\\.)`),
  // `const { stream } = backend.ai`, `const { stream: define } = ai`.
  new RegExp(`\\{[^{}]*\\b${call}\\b[^{}]*\\}\\s*=\\s*(?:[\\w$]+\\s*\\.\\s*)*ai\\b(?!\\s*[.(])`),
  // `const { ai: { stream } } = backend`.
  new RegExp(`\\bai\\s*:\\s*\\{[^{}]*\\b${call}\\b[^{}]*\\}[^{}]*\\}\\s*=`),
  // `stream({ name: …`, on an object of any name or on none.
  new RegExp(`\\b${call}\\s*\\(\\s*\\{\\s*name\\s*:`),
]
const AI_FORMS = { stream: aiForms('stream'), chat: aiForms('chat'), knowledge: aiForms('knowledge') }

/** Whether `code`, its comments blanked out, defines something with `ai.<call>`. */
export const definesWithAi = (code: string, call: keyof typeof AI_FORMS): boolean => AI_FORMS[call].some(form => form.test(code))

/** Whether a file of the app's functions directory defines an `ai.stream`, which needs the `persistentTextStreaming` component mounted. */
export function definesStream(rootDir: string): boolean {
  return sourceFiles(join(rootDir, resolveFunctionsDir(rootDir))).some((file) => {
    // A file can go between the listing and its read: a checkout, a rebase.
    return definesWithAi(withoutComments(readTextIfPresent(file) ?? ''), 'stream')
  })
}
