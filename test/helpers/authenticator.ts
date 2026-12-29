import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'

// What a device's authenticator does when a page asks it for a new passkey:
// a key pair of its own, and an answer Better Auth's passkey routes verify
// for real. No attestation, as the package's options ask for.

/** One CBOR head: a major type and its argument, up to two bytes. */
function head(major: number, value: number): Buffer {
  if (value < 24) return Buffer.from([(major << 5) | value])
  return value < 256 ? Buffer.from([(major << 5) | 24, value]) : Buffer.from([(major << 5) | 25, value >> 8, value & 0xFF])
}
const integer = (value: number) => (value < 0 ? head(1, -1 - value) : head(0, value))
const bytes = (value: Buffer) => Buffer.concat([head(2, value.length), value])
const text = (value: string) => Buffer.concat([head(3, value.length), Buffer.from(value)])
const map = (...pairs: Array<[Buffer, Buffer]>) => Buffer.concat([head(5, pairs.length), ...pairs.flat()])

/** The answer of `navigator.credentials.create`, as JSON, to a route's registration options. */
export function newPasskey(options: { challenge: string, rp: { id?: string } }, origin: string) {
  const { x, y } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' })
  const id = randomBytes(32)
  // An ES256 key on P-256, as COSE writes one.
  const key = map([integer(1), integer(2)], [integer(3), integer(-7)], [integer(-1), integer(1)], [integer(-2), bytes(Buffer.from(x!, 'base64url'))], [integer(-3), bytes(Buffer.from(y!, 'base64url'))])
  const authData = Buffer.concat([
    createHash('sha256').update(options.rp.id ?? new URL(origin).hostname).digest(),
    // The person present and verified, and a credential attached; a counter of zero; no model.
    Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16),
    Buffer.from([0, id.length]), id, key,
  ])
  return {
    id: id.toString('base64url'),
    rawId: id.toString('base64url'),
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin, crossOrigin: false })).toString('base64url'),
      attestationObject: map([text('fmt'), text('none')], [text('attStmt'), map()], [text('authData'), bytes(authData)]).toString('base64url'),
      transports: ['internal'],
    },
  }
}
