import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { endWithProcess, OWN_GROUP, stopChild } from './child-processes'
import { shellEnv } from './shell-env'

// A CLI the app installed (Nuxt's, Vitest's), run with this Node and its
// output read back: what `analyze` builds with and `check` checks with.

/** Whether the app can load `name` from its root. */
export function isInstalled(rootDir: string, name: string): boolean {
  return (createRequire(join(rootDir, 'package.json')).resolve.paths(name) ?? []).some(dir => existsSync(join(dir, name, 'package.json')))
}

/** The entry of a CLI, resolved from the app's root by its package and the first of `names` the package declares. `undefined` when it is not installed there. */
export function projectBin(rootDir: string, pkg: string, names: readonly string[] = [pkg]): string | undefined {
  try {
    const manifestPath = createRequire(join(rootDir, 'package.json')).resolve(`${pkg}/package.json`)
    const { bin } = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { bin?: string | Record<string, string> }
    const file = typeof bin === 'string' ? bin : names.map(name => bin?.[name]).find(Boolean)
    return file ? join(dirname(manifestPath), file) : undefined
  }
  catch {
    return undefined
  }
}

/** How much of each stream a run keeps, its end: a test that logs without stopping must not fill the memory. */
const KEPT_CHARS = 16_000_000

/** How a run ended. */
export interface ProjectRun {
  ok: boolean
  timedOut: boolean
  /** What it printed, stdout then stderr, without colours. */
  output: string
}

/**
 * Run a CLI {@link projectBin} found, in the app and as CI would: no
 * question, no colour, and no value of the app's `.env` beyond what the CLI
 * loads itself. It never outlives this process, nor `timeout` by more than a
 * few seconds, and neither does what it started. Rejects only when it cannot
 * start.
 */
export function runProjectBin(rootDir: string, cli: string, args: readonly string[], { timeout, env = {} }: { timeout: number, env?: NodeJS.ProcessEnv }): Promise<ProjectRun> {
  return new Promise((resolve, reject) => {
    // This Node running a CLI the project installed, never through a shell.
    const child = endWithProcess(spawn(process.execPath, [cli, ...args], { cwd: rootDir, env: { ...shellEnv(), CI: '1', NO_COLOR: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, detached: OWN_GROUP.detached }))
    const written = { stdout: '', stderr: '' }
    for (const stream of ['stdout', 'stderr'] as const) {
      child[stream].setEncoding('utf8').on('data', (chunk: string) => {
        written[stream] += chunk
        if (written[stream].length > 2 * KEPT_CHARS) written[stream] = written[stream].slice(-KEPT_CHARS)
      })
    }
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      stopChild(child)
    }, timeout)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ ok: code === 0 && !timedOut, timedOut, output: stripVTControlCharacters(`${written.stdout}\n${written.stderr}`) })
    })
  })
}

/** The end of a failed run's output on one line, `chars` long at most. */
export function outputTail(output: string, chars = 800): string {
  return output.split('\n').map(line => line.trim()).filter(Boolean).slice(-6).join(' | ').slice(0, chars)
}
