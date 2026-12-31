import { toHex } from '../core/tokens.js'
import { isShownInline, MAX_SIGNED_URL_TTL } from './files.js'

// The bucket large files go to: Cloudflare R2, or Amazon S3. Requests are
// signed here (AWS Signature Version 4, which both take), so no SDK joins
// the backend's bundle. Every request goes to the endpoint's own origin,
// the bucket in the path, so a page's security policy names one origin.

/** Files larger than this go to the bucket, once there is one. */
export const BUCKET_FILE_FROM = 8 * 1024 * 1024

/** The largest file one request sends to a bucket: 5 GB, under what R2 and S3 take. */
export const BUCKET_FILE_MAX = 5_000_000_000

/** The largest JPEG, PNG or WebP whose metadata is stripped: it is read whole, in an action's 64 MB. */
export const STRIPPED_IMAGE_MAX = 20 * 1024 * 1024

/** How long a URL an upload is sent to works. A request that started before then finishes. */
const BUCKET_UPLOAD_MS = 60 * 60 * 1000

/** How long a request that moves no bytes through the function may take: a copy of the largest file. */
const REQUEST_MS = 4 * 60 * 1000

/** The variables that name the bucket, on the deployment: all four, or no bucket. */
export const BUCKET_ENV = ['STORAGE_ENDPOINT', 'STORAGE_BUCKET', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY'] as const

/** A bucket and the key that opens it. */
export interface Bucket {
  /** The S3 API's origin, such as `https://<account>.r2.cloudflarestorage.com`. */
  endpoint: string
  name: string
  accessKeyId: string
  secretAccessKey: string
}

/** The bucket the environment names, or `null` without one: a file then stays in Convex storage. */
export function bucketOf(env: Partial<Record<typeof BUCKET_ENV[number], string | undefined>>): Bucket | null {
  const [endpoint, name, accessKeyId, secretAccessKey] = BUCKET_ENV.map(key => env[key]?.trim())
  if (!endpoint || !name || !accessKeyId || !secretAccessKey) return null
  return { endpoint: endpoint.replace(/\/+$/, ''), name, accessKeyId, secretAccessKey }
}

/** The region a signature names: the one in an Amazon endpoint, else `auto`, R2's only one. */
export function regionOf(endpoint: string): string {
  return /\bs3[.-]([a-z]{2}(?:-[a-z]+)+-\d+)\.amazonaws\.com/.exec(endpoint)?.[1] ?? 'auto'
}

const encoder = new TextEncoder()

async function hmac(key: Uint8Array | ArrayBuffer, text: string): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey('raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', imported, encoder.encode(text))
}

const sha256 = async (text: string): Promise<string> => toHex(await crypto.subtle.digest('SHA-256', encoder.encode(text)))

/** A query part as Signature Version 4 encodes it. */
const encoded = (text: string): string => encodeURIComponent(text).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)

/** What a signature is made over. */
export interface SignedParts {
  method: string
  url: URL
  /** The headers the request must carry as they are, by lower-case name. */
  headers: Record<string, string>
  region: string
  accessKeyId: string
  secretAccessKey: string
  /** When it was signed, epoch ms. */
  at: number
}

/** The date a signature names, `20261231T235959Z`. */
const stampOf = (at: number): string => new Date(at).toISOString().replace(/[-:]|\.\d{3}/g, '')

/** The scope and the signed headers of a request, and its signature once its query is whole. */
function signer({ method, url, headers, region, accessKeyId, secretAccessKey, at }: SignedParts) {
  const all: Record<string, string> = { host: url.host, ...headers }
  const names = Object.keys(all).sort()
  const stamp = stampOf(at)
  const day = stamp.slice(0, 8)
  const scope = `${day}/${region}/s3/aws4_request`
  return {
    stamp,
    signedHeaders: names.join(';'),
    credential: `${accessKeyId}/${scope}`,
    async signature(): Promise<string> {
      const query = [...url.searchParams].map(([name, value]) => `${encoded(name)}=${encoded(value)}`).sort().join('&')
      const request = [method, url.pathname, query, ...names.map(name => `${name}:${all[name]!.trim()}`), '', names.join(';'), 'UNSIGNED-PAYLOAD'].join('\n')
      let key: Uint8Array | ArrayBuffer = encoder.encode(`AWS4${secretAccessKey}`)
      for (const part of [day, region, 's3', 'aws4_request']) key = await hmac(key, part)
      return toHex(await hmac(key, ['AWS4-HMAC-SHA256', stamp, scope, await sha256(request)].join('\n')))
    },
  }
}

/** A URL that carries its own signature, and works for `expiresIn` seconds from `at`. */
export async function presign(parts: SignedParts, expiresIn: number): Promise<string> {
  const url = new URL(parts.url)
  const { stamp, signedHeaders, credential, signature } = signer({ ...parts, url })
  const query = { 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': credential, 'X-Amz-Date': stamp, 'X-Amz-Expires': String(expiresIn), 'X-Amz-SignedHeaders': signedHeaders }
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
  url.searchParams.set('X-Amz-Signature', await signature())
  return url.href
}

/** An object's address: the bucket in the path, on the endpoint's origin. Keys are the component's own, of letters, digits, `/` and `-`. */
const addressOf = (bucket: Bucket, key: string): URL => new URL(`${bucket.endpoint}/${bucket.name}/${key}`)

const partsOf = (bucket: Bucket, method: string, key: string, headers: Record<string, string>, at: number): SignedParts =>
  ({ method, url: addressOf(bucket, key), headers, region: regionOf(bucket.endpoint), accessKeyId: bucket.accessKeyId, secretAccessKey: bucket.secretAccessKey, at })

/** One request to the bucket from an action, signed in its headers. */
async function callBucket(bucket: Bucket, method: string, key: string, { headers = {}, body }: { headers?: Record<string, string>, body?: Uint8Array } = {}): Promise<Response> {
  const at = Date.now()
  const signed = { ...headers, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD', 'x-amz-date': stampOf(at) }
  const parts = partsOf(bucket, method, key, signed, at)
  const { credential, signedHeaders, signature } = signer(parts)
  // fallow-ignore-next-line security-sinks -- the URL is the bucket the deployment's own STORAGE_ENDPOINT names, and a key the component made; no request value reaches it; verified 2026-12-31
  return fetch(parts.url, {
    method,
    headers: { ...signed, Authorization: `AWS4-HMAC-SHA256 Credential=${credential}, SignedHeaders=${signedHeaders}, Signature=${await signature()}` },
    ...(body ? { body: body as BodyInit } : {}),
    signal: AbortSignal.timeout(REQUEST_MS),
  })
}

/** The bucket's answer to a request it did not take, as an error a later attempt may get past. */
async function failed(response: Response, what: string): Promise<Error> {
  const code = /<Code>(\w+)<\/Code>/.exec(await response.text().catch(() => ''))?.[1]
  return new Error(`[nuxt-backend] The storage bucket did not ${what}: it answered ${response.status}${code ? ` (${code})` : ''}.`)
}

/** The headers a kept object is served with: the type read from its bytes, shown in the page or downloaded, as a signed URL of Convex storage answers. */
export function servedHeaders(contentType: string): Record<string, string> {
  return {
    'cache-control': 'private, max-age=86400',
    'content-disposition': isShownInline(contentType) ? 'inline' : 'attachment',
    'content-type': contentType,
  }
}

/**
 * Where a file is sent, and the headers it goes with. The signature covers
 * its size, so no larger one is taken, and `If-None-Match`, so a second file
 * never replaces the first: what was checked is what is kept.
 */
export async function uploadRequest(bucket: Bucket, key: string, { size, headers = { 'content-type': 'application/octet-stream' } }: { size: number, headers?: Record<string, string> }): Promise<{ url: string, headers: Record<string, string> }> {
  const sent = { ...headers, 'if-none-match': '*' }
  const url = await presign(partsOf(bucket, 'PUT', key, { ...sent, 'content-length': String(size) }, Date.now()), BUCKET_UPLOAD_MS / 1000)
  return { url, headers: sent }
}

/**
 * An object's URL until `expires` (epoch ms, at most seven days on). It is
 * signed as of seven days before then, whenever it is made, so the same
 * expiry is the same URL, and the browser's copy of the file holds.
 */
export function objectUrl(bucket: Bucket, key: string, expires: number): Promise<string> {
  return presign(partsOf(bucket, 'GET', key, {}, expires - MAX_SIGNED_URL_TTL), MAX_SIGNED_URL_TTL / 1000)
}

/** A part of an object: its bytes, the whole object's size, and the version they are of. */
export interface ObjectPart { bytes: Uint8Array, size: number, etag: string }

/** Read an object's bytes from `start`, `length` at most, of the version `etag` names; `null` when it is gone, replaced or empty. */
export async function readPart(bucket: Bucket, key: string, { start, length, etag }: { start: number, length: number, etag?: string }): Promise<ObjectPart | null> {
  const response = await callBucket(bucket, 'GET', key, { headers: { range: `bytes=${start}-${start + length - 1}`, ...(etag ? { 'if-match': etag } : {}) } })
  if (response.status === 404 || response.status === 412 || response.status === 416) return null
  if (!response.ok) throw await failed(response, 'send a file')
  const bytes = new Uint8Array(await response.arrayBuffer())
  const size = Number(/\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1] ?? bytes.byteLength)
  return { bytes, size, etag: response.headers.get('etag') ?? '' }
}

/** Keep bytes under a key, with the headers they are served with. */
export async function putObject(bucket: Bucket, key: string, body: Uint8Array, contentType: string): Promise<void> {
  const response = await callBucket(bucket, 'PUT', key, { headers: servedHeaders(contentType), body })
  if (!response.ok) throw await failed(response, 'keep a file')
}

/** Copy the version `etag` names of an object to a key of its own, inside the bucket, with the headers it is served with. Answers whether that version was still there. */
export async function copyObject(bucket: Bucket, from: string, to: string, { etag, contentType }: { etag: string, contentType: string }): Promise<boolean> {
  const response = await callBucket(bucket, 'PUT', to, {
    headers: {
      ...servedHeaders(contentType),
      'x-amz-copy-source': `/${bucket.name}/${from}`,
      ...(etag ? { 'x-amz-copy-source-if-match': etag } : {}),
      'x-amz-metadata-directive': 'REPLACE',
    },
  })
  if (response.status === 404 || response.status === 412) return false
  if (!response.ok) throw await failed(response, 'copy a file')
  // A copy that fails once it started answers 200, with the error as its body.
  const answer = await response.text()
  if (answer.includes('<Error>')) throw new Error('[nuxt-backend] The storage bucket did not copy a file: it failed on the way.')
  return true
}

/** Delete an object; one that is gone already is no failure. */
export async function deleteObject(bucket: Bucket, key: string): Promise<void> {
  const response = await callBucket(bucket, 'DELETE', key)
  if (!response.ok && response.status !== 404) throw await failed(response, 'delete a file')
}
