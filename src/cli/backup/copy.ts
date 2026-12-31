import { existsSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runConvex } from '../../convex-cli'
import { deploymentFlags } from '../../env-push'
import { CommandFailure, refusal } from '../failure'
import { encryptFile } from './keys'
import { type Snapshot, UnreadableSnapshot, withSnapshot } from './snapshot'

// Making a copy: export, check, encrypt. The unencrypted export exists in a
// folder of its own that only this user may read, and for as long as this
// takes: it is deleted when the work ends, fails or is stopped, and nothing
// here ever puts it anywhere else.

/** How long an export or an import may take. The Convex CLI waits as long as the deployment works on it. */
export const SNAPSHOT_TIMEOUT_MS = 2 * 60 * 60_000

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/** Run `work` with a folder only this user may read, and delete the folder however that ends, a stop request included. */
export async function inPrivateFolder<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'nuxt-backend-backup-'))
  const clear = () => rmSync(dir, { recursive: true, force: true })
  const stop = (signal: NodeJS.Signals) => {
    clear()
    process.exit(128 + constants.signals[signal])
  }
  for (const signal of STOP_SIGNALS) process.on(signal, stop)
  try {
    return await work(dir)
  }
  finally {
    for (const signal of STOP_SIGNALS) process.off(signal, stop)
    clear()
  }
}

/** Read the ZIP at `path`, and end the command with what it is when it cannot be read. */
export async function readSnapshot<T>(path: string, what: string, work: (snapshot: Snapshot) => Promise<T>): Promise<T> {
  try {
    return await withSnapshot(path, work)
  }
  catch (error) {
    if (error instanceof UnreadableSnapshot) throw new CommandFailure({ code: 'backup-unreadable', message: `${what} can't be read: ${error.message}.` })
    throw error
  }
}

export interface CopyOptions {
  prod: boolean
  /** Whether it holds the files people uploaded. */
  files: boolean
  /** Where the encrypted copy goes: a path from the app's root. */
  out: string
  publicKeys: readonly string[]
}

/** The name a copy gets: `backup-production-2026-12-31-0317.zip.age`, the time in UTC, or `…-0317-2.zip.age` for a second one in that minute. */
export function copyName(rootDir: string, kind: string, prod: boolean): string {
  const [date, time] = new Date().toISOString().split('T')
  const name = `${kind}-${prod ? 'production' : 'dev'}-${date}-${time!.slice(0, 5).replace(':', '')}`
  let file = `${name}.zip.age`
  for (let count = 2; existsSync(resolve(rootDir, file)); count++) file = `${name}-${count}.zip.age`
  return file
}

/**
 * Export the deployment, check that the export can be read, and encrypt it
 * to `out`. `look`, when given, reads what it needs from the export before
 * that is deleted. Answers the copy's size.
 */
export async function makeCopy<T = undefined>(rootDir: string, { prod, files, out, publicKeys }: CopyOptions, look?: (snapshot: Snapshot) => Promise<T>): Promise<{ bytes: number, seen: T | undefined }> {
  const target = resolve(rootDir, out)
  if (existsSync(target)) throw refusal(`${out} is there already: name another file with --out.`, { code: 'backup-exists' })
  return inPrivateFolder(async (dir) => {
    const plain = join(dir, 'snapshot.zip')
    await runConvex(rootDir, ['export', ...deploymentFlags({ prod }), '--path', plain, ...(files ? ['--include-file-storage'] : [])], { timeout: SNAPSHOT_TIMEOUT_MS })
    // The Convex CLI ends well when another export is still being made.
    if (!existsSync(plain)) throw new CommandFailure({ code: 'deployment-unanswered', message: 'Convex is still making an export: run this again once it is done.', kind: 'unanswered' })
    const seen = await readSnapshot(plain, 'what Convex exported', async (snapshot) => {
      // Reads every table, and so checks each one.
      await snapshot.tables()
      return look?.(snapshot)
    })
    // Under another name until it is whole, so a file with a copy's name is one.
    const partial = `${target}.partial`
    try {
      rmSync(partial, { force: true })
      await encryptFile(plain, partial, publicKeys)
      renameSync(partial, target)
    }
    finally {
      rmSync(partial, { force: true })
    }
    return { bytes: statSync(target).size, seen }
  })
}
