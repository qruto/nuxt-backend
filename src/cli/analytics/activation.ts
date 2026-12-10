import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { finding, type PreflightFinding } from '../../findings'
import { resolveFunctionsDir } from '../../scaffold'
import { byLayout } from '../../layout'

// --- doctor: the growth funnel's activation step ---

/** `activation: 'app.…'` as `defineBackend({ events })` takes it in `backend/backend.ts` (`setupAudit`, in a 0.6 app's `backend/audit.ts`). */
const ACTIVATION = /\bactivation:\s*['"`](app(?:\.[a-z][a-z0-9_]*)+)['"`]/

/** A source without its comments: a kind named only in a comment is neither named nor recorded. */
const codeOf = (path: string): string => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** Every `.ts` file of the functions directory but the generated ones, by path. */
function backendSources(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '_generated' || entry.name === 'node_modules') continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...backendSources(path))
    else if (/\.ts$/.test(entry.name) && !/\.(?:test|spec)\.ts$/.test(entry.name)) files.push(path)
  }
  return files
}

/**
 * Whether the app records the activation it names: a kind of its own
 * (`app.…`) that `defineBackend({ events: { activation } })` names in
 * `backend/backend.ts` (`setupAudit` in a 0.6 app's `backend/audit.ts`)
 * and nothing else in the backend mentions leaves the funnel's activation
 * step at zero. A package kind, and no activation named (an account's first
 * `app.*` event counts), say nothing.
 *
 * @internal
 */
export function activationFindings(rootDir: string): PreflightFinding[] {
  const dir = join(rootDir, resolveFunctionsDir(rootDir))
  const auditFile = join(dir, byLayout(rootDir, 'backend.ts', 'audit.ts'))
  if (!existsSync(auditFile)) return []
  const kind = ACTIVATION.exec(codeOf(auditFile))?.[1]
  if (!kind) return []
  // The kind as a string literal, in any of the three quotes.
  const literals = ['\'', '"', '`'].map(quote => `${quote}${kind}${quote}`)
  // The file that names it mentions it once; a second mention there records it too.
  const mentions = (path: string): number => literals.reduce((count, literal) => count + codeOf(path).split(literal).length - 1, 0)
  const recorded = backendSources(dir).some(path => mentions(path) > (path === auditFile ? 1 : 0))
  if (recorded) return [finding('analytics-activation', 'pass', `${kind}, the funnel's activation, is recorded by a backend file.`)]
  return [finding(
    'analytics-activation',
    'warn',
    `${byLayout(rootDir, 'defineBackend({ events: { activation } })', 'setupAudit({ activation })')} names ${kind}, which no backend file records: the growth funnel's activation step stays at zero.`,
    `Record it where a person first gets value: \`await ${byLayout(rootDir, 'backend.events', 'audit')}.recordBackendEvent(ctx, { type: '${kind}' })\`, or name the kind you do record.`,
  )]
}
