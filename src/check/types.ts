// The types half of `check`: `nuxt typecheck`, and whether it could see the
// backend at all. Until codegen has run, the module declares `#backend/api`
// as `any` so a new project still type checks (src/aliases.ts), and nothing
// leads the checker into the functions directory: a misspelled `api.` name
// and every mistake in `backend/` pass without a word.

import { existsSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { generatedModules } from '../aliases'
import { sourceFiles } from '../backend-sources'
import type { Failure } from '../cli/failure'
import { packageManagerOf } from '../cli/deploy/package-manager'
import { selectedDeployment } from '../env-push'
import { resolveFunctionsDir } from '../functions-dir'
import { isInstalled, outputTail, projectBin, runProjectBin } from '../project-bin'
import { readTextIfPresent } from '../source-text'
import { failedStep, oneLine, STEP_TIMEOUT, type StepResult } from './steps'

/** A diagnostic as `vue-tsc` prints it into a pipe: `app/app.vue(3,7): error TS2322: …`. */
const DIAGNOSTIC = /^(?:(.+)\((\d+),(\d+)\): )?error (TS\d+): (.+)$/

/** The type errors in the checker's output, each once: a file two of Nuxt's TypeScript projects share is reported by both. */
export function typeErrors(output: string): string[] {
  const found = output.split(/\r?\n/).flatMap((line) => {
    const match = DIAGNOSTIC.exec(line.trim())
    if (!match) return []
    const [, file, row, column, code, message] = match
    return [oneLine(`${file ? `${file}:${row}:${column} ` : ''}${code}: ${message}`)]
  })
  return [...new Set(found)]
}

/**
 * The files of the functions directory codegen has not seen: written since
 * it last ran, so neither they nor the `api` names they add were type
 * checked. Convex leaves out `schema.ts`, a file with a second dot or a space in its
 * path, one with no import or export, and a component of its own. Empty when
 * `_generated/api.d.ts` has no list to compare with.
 */
export function unseenFiles(rootDir: string): string[] {
  const functionsDir = resolveFunctionsDir(rootDir)
  if (generatedModules(rootDir, functionsDir) === null) return []
  const dir = join(rootDir, functionsDir)
  const seen = new Set([...readFileSync(join(dir, '_generated/api.d.ts'), 'utf8').matchAll(/from ["']\.\.\/(.+?)\.js["']/g)].map(match => match[1]!))
  const files = sourceFiles(dir).map(path => relative(dir, path).split(sep).join('/'))
  const components = files.filter(file => file.endsWith('/convex.config.ts')).map(file => file.slice(0, -'convex.config.ts'.length))
  return files.filter((file) => {
    if (!/^[^. ]+\.[jt]s$/.test(file) || /^schema\.[jt]s$/.test(file) || components.some(component => file.startsWith(component))) return false
    return !seen.has(file.slice(0, -3)) && /^\s*(?:import|export)\b/m.test(readFileSync(join(dir, file), 'utf8'))
  }).map(file => `${functionsDir}/${file}`)
}

/** What kept the type check from seeing the backend, when something did. */
async function blindSpot(rootDir: string): Promise<Failure | null> {
  const functionsDir = resolveFunctionsDir(rootDir)
  if (!existsSync(join(rootDir, functionsDir))) return null
  const fix = (await selectedDeployment(rootDir)).kind === 'none' ? 'npx nuxt-backend dev --anonymous' : 'npx nuxt-backend dev'
  const types = readTextIfPresent(join(rootDir, functionsDir, '_generated/api.d.ts'))
  // Convex writes a stub first, `api: AnyApi`, and the types once a push went through.
  if (types === undefined || /\bapi: AnyApi\b/.test(types)) {
    return { code: 'backend-types-missing', message: `${functionsDir}/_generated ${types === undefined ? 'does not exist yet' : 'has no types yet'}, so ${functionsDir}/ and every \`api.\` call in the app went unchecked. The backend writes it when it starts: leave the command running until it has, then check again.`, fix }
  }
  const unseen = unseenFiles(rootDir)
  return unseen.length === 0
    ? null
    : { code: 'backend-types-stale', message: oneLine(`${unseen.join(', ')} ${unseen.length === 1 ? 'is' : 'are'} newer than ${functionsDir}/_generated, so ${unseen.length === 1 ? 'it' : 'they'} went unchecked. The backend rewrites it while it runs: leave the command running until it has, then check again.`), fix }
}

/** The dev dependencies `nuxt typecheck` needs that the app lacks. None when it uses Golar, Nuxt's other checker. */
const missingCheckers = (rootDir: string): string[] => isInstalled(rootDir, 'golar') ? [] : ['typescript', 'vue-tsc'].filter(name => !isInstalled(rootDir, name))

/** What to install for each. `vue-tsc` 3 loads a file of TypeScript's that TypeScript 7, npm's `latest`, no longer has. */
const CHECKER_SPECS: Record<string, string> = { 'typescript': 'typescript@6', 'vue-tsc': 'vue-tsc' }

const INSTALL_DEV = { npm: 'npm install -D', pnpm: 'pnpm add -D', yarn: 'yarn add -D', bun: 'bun add -d' } as const

/** What `nuxt typecheck` itself reported. */
async function checkerFailures(rootDir: string): Promise<Failure[]> {
  const cli = projectBin(rootDir, 'nuxt', ['nuxt', 'nuxi'])
  if (!cli) return [{ code: 'nuxt-missing', message: 'Nuxt is not installed in this project, so no type was checked.', fix: `${packageManagerOf(rootDir)} install` }]
  const missing = missingCheckers(rootDir)
  if (missing.length > 0) return [{ code: 'type-checker-missing', message: `${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not installed, and \`nuxt typecheck\` needs ${missing.length === 1 ? 'it' : 'them'}: no type was checked.`, fix: `${INSTALL_DEV[packageManagerOf(rootDir)]} ${missing.map(name => CHECKER_SPECS[name]).join(' ')}` }]
  const { ok, timedOut, output } = await runProjectBin(rootDir, cli, ['typecheck'], { timeout: STEP_TIMEOUT })
  if (ok) return []
  if (timedOut) return [{ code: 'type-check-failed', message: `\`nuxt typecheck\` did not end within ${STEP_TIMEOUT / 60_000} minutes.` }]
  const errors = typeErrors(output)
  return errors.length > 0
    ? errors.map(message => ({ code: 'type-error', message }))
    : [{ code: 'type-check-failed', message: `\`nuxt typecheck\` failed: ${outputTail(output)}` }]
}

/** Type check the app and its backend. What kept the backend out of sight comes first: it explains the errors after it. */
export async function checkTypes(rootDir: string): Promise<StepResult> {
  const blind = await blindSpot(rootDir)
  const failures = await checkerFailures(rootDir)
  const functionsDir = resolveFunctionsDir(rootDir)
  if (!blind && failures.length === 0) return { name: 'types', status: 'pass', summary: `no type errors in the app or in ${functionsDir}/`, errors: [] }
  const count = failures.filter(failure => failure.code === 'type-error').length
  const summary = [
    ...count > 0 ? [`${count} type ${count === 1 ? 'error' : 'errors'}`] : failures.length > 0 ? ['the type check did not run to its end'] : [],
    ...blind ? [`${count === 0 && failures.length === 0 ? 'no type errors in the app, but ' : ''}${blind.code === 'backend-types-missing' ? `${functionsDir}/ was not checked` : `part of ${functionsDir}/ was not checked`}`] : [],
  ].join('; ')
  return failedStep('types', () => summary, [...blind ? [blind] : [], ...failures])
}
