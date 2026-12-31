import { createReadStream, createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import { readTextIfPresent } from '../../source-text'
import { refusal } from '../failure'

// A copy is encrypted with age (https://age-encryption.org), a file format
// with many readers: a copy opens with the `age` command too, without this
// package. Anyone may encrypt with the public keys in `backup.pub`, which the
// app commits; only a private key opens the copy. So whatever makes the
// copies, a GitHub Action above all, holds nothing that reads one.

/** The file with the public keys, beside `package.json`: one to a line, `#` starts a comment. */
export const PUBLIC_KEYS_FILE = 'backup.pub'

/** The name the private key has in the env and in `.env.local`. */
export const PRIVATE_KEY_NAME = 'BACKUP_PRIVATE_KEY'

/** The library loads when a copy is made or opened, and never for another command. */
const age = () => import('age-encryption')

/** A new private key: post-quantum, as the library makes them. */
export async function newPrivateKey(): Promise<string> {
  return (await age()).generateIdentity()
}

/** The public key of a private one. */
export async function publicKeyOf(privateKey: string): Promise<string> {
  try {
    return await (await age()).identityToRecipient(privateKey)
  }
  catch {
    throw refusal(`${PRIVATE_KEY_NAME} is not a private key of age: one starts with AGE-SECRET-KEY-.`, { code: 'backup-key' })
  }
}

/** The public keys `backup.pub` lists; undefined without the file. */
export function readPublicKeys(rootDir: string): string[] | undefined {
  return readTextIfPresent(join(rootDir, PUBLIC_KEYS_FILE))?.split(/\r?\n/).map(line => line.replace(/#.*/, '').trim()).filter(Boolean)
}

/** Encrypt the file at `from` for each of these keys, into a new file at `to`. */
export async function encryptFile(from: string, to: string, publicKeys: readonly string[]): Promise<void> {
  const encrypter = new (await age()).Encrypter()
  let content: Bytes
  try {
    for (const key of publicKeys) encrypter.addRecipient(key)
    content = await encrypter.encrypt(read(from))
  }
  catch (error) {
    throw refusal(`a key in ${PUBLIC_KEYS_FILE} can't be used: ${error instanceof Error ? error.message : error}.`, { code: 'backup-key' })
  }
  await write(content, to)
}

/** Why a copy did not open. */
export class SealedCopy extends Error {
  override name = 'SealedCopy'
  readonly reason: 'other-key' | 'damaged'
  constructor(reason: SealedCopy['reason']) {
    super(reason)
    this.reason = reason
  }
}

/**
 * Decrypt the copy at `from` into a new file at `to`. The whole copy is read
 * and checked before this resolves: one that was cut off or changed throws
 * {@link SealedCopy}, whatever part of it was fine.
 */
export async function decryptFile(from: string, to: string, privateKey: string): Promise<void> {
  const decrypter = new (await age()).Decrypter()
  await publicKeyOf(privateKey)
  decrypter.addIdentity(privateKey)
  try {
    await write(await decrypter.decrypt(read(from)), to)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== undefined) throw error
    throw new SealedCopy(error instanceof Error && /no identity matched/.test(error.message) ? 'other-key' : 'damaged')
  }
}

/** The web stream the library takes and gives, as the DOM's types have it. */
type Bytes = globalThis.ReadableStream<Uint8Array>

const read = (path: string) => Readable.toWeb(createReadStream(path)) as unknown as Bytes

/** For the owner's eyes, and never over a file that is there. */
async function write(content: Bytes, path: string): Promise<void> {
  await pipeline(Readable.fromWeb(content as unknown as ReadableStream), createWriteStream(path, { flags: 'wx', mode: 0o600 }))
}
