/**
 * The source files of an app's functions directory, and what their text
 * alone tells the CLI: whether the app streams, which decides a mount of
 * `convex.config.ts`.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveFunctionsDir } from './functions-dir'

/** Every source file under `dir`, generated code and dependencies aside. */
export function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '_generated' || entry.name === 'node_modules' || entry.name.startsWith('.')) return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.[cm]?[jt]s$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

/** `code` with its comments blanked out; strings and template literals stay as written. */
export const withoutComments = (code: string) =>
  code.replace(/(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, match => match.startsWith('/') ? ' ' : match)

/**
 * What defines an `ai.stream`, as the code may write it. The AI SDK's
 * `agent.stream({ prompt })` and its `{ stream }` results are none of these.
 */
const AI_STREAM_FORMS = [
  // `ai.stream`, `backend.ai.stream`: called, or kept under another name.
  /\bai\s*\.\s*stream\b/,
  // `const { stream } = backend.ai`, `const { stream: define } = ai`.
  /\{[^{}]*\bstream\b[^{}]*\}\s*=\s*(?:[\w$]+\s*\.\s*)*ai\b(?!\s*[.(])/,
  // `const { ai: { stream } } = backend`.
  /\bai\s*:\s*\{[^{}]*\bstream\b[^{}]*\}[^{}]*\}\s*=/,
  // `stream({ name: …`, on an object of any name or on none.
  /\bstream\s*\(\s*\{\s*name\s*:/,
]

/** Whether a file of the app's functions directory defines an `ai.stream`, which needs the `persistentTextStreaming` component mounted. */
export function definesStream(rootDir: string): boolean {
  return sourceFiles(join(rootDir, resolveFunctionsDir(rootDir))).some((file) => {
    const code = withoutComments(readFileSync(file, 'utf8'))
    return AI_STREAM_FORMS.some(form => form.test(code))
  })
}
