/**
 * The time a manifest was signed, said by someone else: a time-stamping
 * authority's token over the signature (RFC 3161), kept in the COSE
 * signature's unprotected header as C2PA's `sigTst2`. It proves the
 * signature existed then, so it stays valid once the certificate expired.
 * Only a hash of the signature is sent, never a byte of the file.
 */
import { concatBytes } from '../../core/bytes.js'
import { isLoopbackUrl } from '../../core/loopback.js'
import { type CborValue, encodeCbor } from './cbor.js'
import { derChildren, derElement } from './der.js'
import type { Stamper } from './manifest.js'
import { firstTime } from './first-time.js'
import { logBackend } from '../../core/log.js'

/** DigiCert's public time-stamping authority, which asks for no account. It serves plain HTTP: the token is signed, and the request holds a hash. */
const DEFAULT_TIMESTAMP_URL = 'http://timestamp.digicert.com'

/** How long an authority may take: the file is stored without its token after that. */
const TIMEOUT_MS = 5000

/** A TimeStampReq up to the hash: version 1, SHA-256. */
const REQUEST_HEAD = Uint8Array.of(0x30, 0x39, 0x02, 0x01, 0x01, 0x30, 0x31, 0x30, 0x0D, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00, 0x04, 0x20)
/** `certReq` true: a token without its certificates can't be checked later. */
const REQUEST_END = Uint8Array.of(0x01, 0x01, 0xFF)

/** The room a stamped signature's unprotected header takes, whatever the token's size: a manifest's length is settled before it is signed. */
const HEADER_LENGTH = 10 * 1024
/** The largest token that fits there, with 256 bytes of padding left: a shorter pad would be a byte off. */
const MAX_TOKEN_BYTES = HEADER_LENGTH - 512

/** Whether `bytes` holds `part` somewhere. */
function holds(bytes: Uint8Array, part: Uint8Array): boolean {
  for (let at = bytes.indexOf(part[0]!); at !== -1 && at + part.length <= bytes.length; at = bytes.indexOf(part[0]!, at + 1)) {
    if (part.every((byte, i) => bytes[at + i] === byte)) return true
  }
  return false
}

/** The TimeStampToken of a TimeStampResp that grants one for `hash`. */
function tokenOf(response: Uint8Array, hash: Uint8Array): Uint8Array {
  const [statusInfo, token] = derChildren(response, derElement(response, 0))
  const [status] = derChildren(response, statusInfo!)
  // Granted, or granted with modifications.
  if (response[status!.start]! > 1 || !token) throw new Error('C2PA: the time-stamping authority granted no token.')
  const bytes = response.slice(token.at, token.end)
  if (!holds(bytes, hash)) throw new Error('C2PA: the time-stamping authority answered for another signature.')
  if (bytes.length > MAX_TOKEN_BYTES) throw new Error(`C2PA: a time stamp of ${bytes.length} bytes has no room in the manifest.`)
  return bytes
}

/** The authority's token for the bytes that countersign a signature. Throws when it can't be reached or grants none. */
async function requestTimestamp(url: string, toStamp: Uint8Array): Promise<Uint8Array> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', toStamp as Uint8Array<ArrayBuffer>))
  // fallow-ignore-next-line security-sinks -- url is the package's constant or `ai.provenance.timestamp` of the app's own backend file, never request input; verified 2026-12-31
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/timestamp-query', 'Accept': 'application/timestamp-reply' },
    body: concatBytes([REQUEST_HEAD, hash, REQUEST_END]) as Uint8Array<ArrayBuffer>,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`C2PA: the time-stamping authority answered ${response.status}.`)
  return tokenOf(new Uint8Array(await response.arrayBuffer()), hash)
}

/** The unprotected header with the token, or with none, padded to `HEADER_LENGTH`. */
export function timestampHeader(token: Uint8Array | null): Record<string, CborValue> {
  const header: Record<string, CborValue> = token ? { sigTst2: { tstTokens: [{ val: token }] } } : {}
  // The empty pad's own head is one byte; a pad of 256 bytes to 64 KiB has a head of three.
  const pad = HEADER_LENGTH - encodeCbor({ ...header, pad: new Uint8Array(0) }).length - 2
  return { ...header, pad: new Uint8Array(pad) }
}

/** How long an authority that failed is left alone: an outage never slows each file down. */
const RETRY_AFTER_MS = 5 * 60 * 1000
const failedAt = new Map<string, number>()

/**
 * What stamps an app's manifests: `ai.provenance.timestamp`, or DigiCert's
 * authority on a deployment in the cloud. `undefined` for none: with
 * `false`, on a local deployment and in tests. A failure is logged once and
 * leaves the manifest without a token.
 */
export function stamperOf(setting: string | false | undefined): Stamper | undefined {
  const deployment = process.env.CONVEX_CLOUD_URL
  const url = setting ?? (deployment && !isLoopbackUrl(deployment) ? DEFAULT_TIMESTAMP_URL : false)
  if (!url) return undefined
  return async (toStamp) => {
    if (Date.now() - (failedAt.get(url) ?? -Infinity) < RETRY_AFTER_MS) return null
    try {
      return await requestTimestamp(url, toStamp)
    }
    catch (error) {
      failedAt.set(url, Date.now())
      const message = `${url} gave no time stamp: generated files are signed without one for the next few minutes. They stop counting as valid when the certificate expires.`
      if (firstTime(message)) logBackend('warn', 'ai.provenance_unstamped', message, error)
      return null
    }
  }
}
