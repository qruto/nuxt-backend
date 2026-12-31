// The secret of an API key: how one is made, and how one is told from
// anything else before the database is asked. Runtime-neutral.

/** The characters of a secret: letters and digits, so a double click takes the whole of it and a shell never quotes it. */
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

/** 43 random characters of 62 are 256 bits. */
const RANDOM_LENGTH = 43

/** The checksum after them, a CRC-32 in the same characters. */
const CHECKSUM_LENGTH = 6

/** The longest a prefix is. */
const PREFIX_MAX = 16

/** What a prefix is: lower-case letters and digits, a letter first. */
const PREFIX = /^[a-z][a-z0-9]*$/

const SECRET = new RegExp(`^[a-z][a-z0-9]{0,${PREFIX_MAX - 1}}_(?:live|test)_[0-9A-Za-z]{${RANDOM_LENGTH + CHECKSUM_LENGTH}}$`)

/** How many random characters the parts a person tells a secret apart by show, at each end. */
const HINT = 4

/** Random characters, each as likely as any other: a byte past the last whole multiple of 62 is drawn again. */
function randomCharacters(length: number): string {
  const limit = 256 - (256 % ALPHABET.length)
  let made = ''
  while (made.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
      if (byte < limit && made.length < length) made += ALPHABET[byte % ALPHABET.length]
    }
  }
  return made
}

/** The CRC-32 of a text, in {@link CHECKSUM_LENGTH} characters. */
function checksum(text: string): string {
  let crc = 0xFFFFFFFF
  for (let index = 0; index < text.length; index++) {
    crc ^= text.charCodeAt(index)
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0)
  }
  let value = (crc ^ 0xFFFFFFFF) >>> 0
  let written = ''
  for (let index = 0; index < CHECKSUM_LENGTH; index++) {
    written = ALPHABET[value % ALPHABET.length] + written
    value = Math.floor(value / ALPHABET.length)
  }
  return written
}

/**
 * The prefix every secret of an app starts with: the one it names, else its
 * name in lower-case letters and digits, so a key found in a log says whose
 * it is.
 */
export function secretPrefix(prefix: string | undefined, name: string | undefined): string {
  if (prefix !== undefined) {
    if (prefix.length <= PREFIX_MAX && PREFIX.test(prefix)) return prefix
    throw new TypeError(`[nuxt-backend] defineBackend: \`apiKeys.prefix\` is a letter, then letters and digits, all lower case, at most ${PREFIX_MAX} characters, not ${JSON.stringify(prefix)}.`)
  }
  return (name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^\d+/, '').slice(0, PREFIX_MAX) || 'app'
}

/**
 * A new secret: `<prefix>_<live|test>_<43 random characters><checksum>`. Made
 * in an action, never in a mutation, whose random source Convex seeds so
 * that it can run one again.
 */
export function newSecret(prefix: string, live: boolean): string {
  const body = `${prefix}_${live ? 'live' : 'test'}_${randomCharacters(RANDOM_LENGTH)}`
  return body + checksum(body)
}

/** Whether a text is a secret as {@link newSecret} writes one, its checksum right: a mistyped or made-up one never reaches the database. */
export function isSecret(text: string): boolean {
  return SECRET.test(text) && checksum(text.slice(0, -CHECKSUM_LENGTH)) === text.slice(-CHECKSUM_LENGTH)
}

/** What a list shows of a secret: how it starts, up to its first random characters, and its last ones. */
export function secretHint(secret: string): { start: string, end: string } {
  return { start: secret.slice(0, secret.length - RANDOM_LENGTH - CHECKSUM_LENGTH + HINT), end: secret.slice(-HINT) }
}
