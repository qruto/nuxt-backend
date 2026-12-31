/**
 * Authenticator apps through an `AUTH_SECRET` rotation. The auth library
 * keeps each account's authenticator key and its backup codes encrypted with
 * the secret that was current when they were made, and re-encrypts neither:
 * once that secret retires, nobody can read them, and the accounts could
 * never sign in again. So `env rotate` moves them to the current secret
 * before it retires the old one.
 *
 * The work is done here, where both secrets are already in hand: what the
 * deployment sends and takes is encrypted (`signingKeys:sealed`, `signingKeys:reseal`).
 */
import { runConvex } from '../convex-cli'
import { type AuthLibrarySecretConfig, authLibrarySecretOptions, type AuthSecretEntry, keySecretVersion } from '../convex/core/secrets'
import { deploymentFlags } from '../env-push'

/** An account's authenticator key and backup codes, encrypted; only the ones to replace on the way back. */
export interface SealedAuthenticator {
  id: string
  secret?: string
  backupCodes?: string
}

/** The deployment's half: a page of the accounts sealed under a secret older than `keyVersion`, and their replacement. */
export interface AuthenticatorStore {
  sealed: (keyVersion: number, cursor: string | null) => Promise<{ rows: SealedAuthenticator[], cursor: string | null }>
  reseal: (keyVersion: number, rows: SealedAuthenticator[]) => Promise<number>
}

/** The store of a real deployment, through the component's internal functions. */
export function authenticatorStore(rootDir: string, prod: boolean): AuthenticatorStore {
  const run = async (fn: string, args: Record<string, unknown>) => {
    const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', fn, JSON.stringify(args)])
    return JSON.parse(stdout) as unknown
  }
  return {
    sealed: (keyVersion, cursor) => run('signingKeys:sealed', { keyVersion, cursor }) as ReturnType<AuthenticatorStore['sealed']>,
    reseal: (keyVersion, rows) => run('signingKeys:reseal', { keyVersion, rows }) as Promise<number>,
  }
}

/** A value under the current secret: `undefined` where it is under it already, `null` where no live secret opens it. */
type Reseal = (value: string | undefined) => Promise<string | null | undefined>

/** Move one value from whichever of `entries` sealed it to the first. */
async function resealWith(entries: readonly AuthSecretEntry[]): Promise<Reseal> {
  const { symmetricDecrypt, symmetricEncrypt } = await import('better-auth/crypto')
  const current = entries[0]!.version
  const { secret } = authLibrarySecretOptions({ current: entries[0]!.value, previous: [], entries: [...entries] })
  const key: AuthLibrarySecretConfig = { keys: new Map(entries.map(entry => [entry.version, entry.value])), currentVersion: current, ...(secret ? { legacySecret: secret } : {}) }
  return async (value) => {
    if (value === undefined || keySecretVersion(value) >= current) return undefined
    try {
      return await symmetricEncrypt({ key, data: await symmetricDecrypt({ key, data: value }) })
    }
    catch {
      return null
    }
  }
}

/** One account's values moved: what to write back, or `null` for nothing, and whether one could not be opened. */
async function resealRow({ id, secret, backupCodes }: SealedAuthenticator, reseal: Reseal): Promise<{ row: SealedAuthenticator | null, unreadable: boolean }> {
  const [key, codes] = [await reseal(secret), await reseal(backupCodes)]
  return {
    row: key || codes ? { id, ...(key ? { secret: key } : {}), ...(codes ? { backupCodes: codes } : {}) } : null,
    unreadable: key === null || codes === null,
  }
}

/**
 * Encrypt every authenticator key and backup code still under an older
 * secret with the current one, the first of `entries`. Answers how many
 * accounts moved, and how many hold something no live secret opens, which is
 * left as it is: it stopped working before.
 */
export async function resealAuthenticators(store: AuthenticatorStore, entries: readonly AuthSecretEntry[]): Promise<{ moved: number, unreadable: number }> {
  const reseal = await resealWith(entries)
  const current = entries[0]!.version
  const total = { moved: 0, unreadable: 0 }
  let cursor: string | null = null
  do {
    const page: Awaited<ReturnType<AuthenticatorStore['sealed']>> = await store.sealed(current, cursor)
    const read = await Promise.all(page.rows.map(row => resealRow(row, reseal)))
    const rows = read.flatMap(({ row }) => row ? [row] : [])
    total.unreadable += read.filter(({ unreadable }) => unreadable).length
    if (rows.length > 0) total.moved += await store.reseal(current, rows)
    cursor = page.cursor
  } while (cursor !== null)
  return total
}
