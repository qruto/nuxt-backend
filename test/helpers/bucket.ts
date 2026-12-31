import { vi } from 'vitest'
import { presign, regionOf } from '../../src/convex/data/bucket'

// A storage bucket in memory, answering `fetch` the way Cloudflare R2 answers
// its S3 API: it checks a presigned upload's signature against the size and
// headers it came with, takes no second object under a key that asks for
// none, reads by range and version, and copies inside itself.

export const BUCKET_ENV_VALUES = {
  STORAGE_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  STORAGE_BUCKET: 'acme-files',
  STORAGE_ACCESS_KEY_ID: 'bucket-key-id',
  STORAGE_SECRET_ACCESS_KEY: 'bucket-secret',
}

interface StoredObject { bytes: Uint8Array, headers: Record<string, string>, etag: string }

/** Name the bucket on the deployment, and stand it in for `fetch`. `objects` is what it holds, by key; `down` makes it answer 503. */
export function fakeBucket() {
  for (const [name, value] of Object.entries(BUCKET_ENV_VALUES)) vi.stubEnv(name, value)
  const objects = new Map<string, StoredObject>()
  const state = { objects, down: false, requests: [] as string[] }
  const base = `${BUCKET_ENV_VALUES.STORAGE_ENDPOINT}/${BUCKET_ENV_VALUES.STORAGE_BUCKET}/`
  let version = 0
  const realFetch = globalThis.fetch
  const refuse = (status: number, code: string) => new Response(`<Error><Code>${code}</Code></Error>`, { status })

  /** Whether a presigned URL was made for this method, these headers and this size. */
  async function signedFor(url: URL, method: string, headers: Record<string, string>): Promise<boolean> {
    const unsigned = new URL(url.origin + url.pathname)
    const names = url.searchParams.get('X-Amz-SignedHeaders')!.split(';').filter(name => name !== 'host')
    const stamp = url.searchParams.get('X-Amz-Date')!.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z')
    const at = Date.parse(stamp)
    const expiresIn = Number(url.searchParams.get('X-Amz-Expires'))
    if (Date.now() < at || Date.now() > at + expiresIn * 1000) return false
    const { STORAGE_ACCESS_KEY_ID: accessKeyId, STORAGE_SECRET_ACCESS_KEY: secretAccessKey } = BUCKET_ENV_VALUES
    const signed = Object.fromEntries(names.map(name => [name, headers[name] ?? '']))
    return await presign({ method, url: unsigned, headers: signed, region: regionOf(url.origin), accessKeyId, secretAccessKey, at }, expiresIn) === url.href
  }

  const answer = async (input: unknown, init: { method?: string, headers?: Record<string, string>, body?: Uint8Array | Blob } = {}): Promise<Response> => {
    const url = new URL(String(input))
    if (!url.href.startsWith(base)) return realFetch(input as string, init as RequestInit)
    const key = url.pathname.slice(new URL(base).pathname.length)
    const method = init.method ?? 'GET'
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]))
    state.requests.push(`${method} ${key}`)
    if (state.down) return refuse(503, 'ServiceUnavailable')
    const body = init.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : undefined
    const sent = body ? { ...headers, 'content-length': String(body.byteLength) } : headers
    if (url.searchParams.has('X-Amz-Signature') ? !await signedFor(url, method, sent) : !headers.authorization?.includes('Credential=bucket-key-id/')) return refuse(403, 'SignatureDoesNotMatch')

    if (method === 'DELETE') {
      objects.delete(key)
      return new Response(null, { status: 204 })
    }
    if (method === 'PUT') {
      const from = headers['x-amz-copy-source']
      if (headers['if-none-match'] === '*' && objects.has(key)) return refuse(412, 'PreconditionFailed')
      const source = from ? objects.get(from.slice(`/${BUCKET_ENV_VALUES.STORAGE_BUCKET}/`.length)) : undefined
      if (from && !source) return refuse(404, 'NoSuchKey')
      if (source && headers['x-amz-copy-source-if-match'] !== source.etag) return refuse(412, 'PreconditionFailed')
      objects.set(key, { bytes: source?.bytes ?? body!, headers, etag: `"${++version}"` })
      return new Response(from ? '<CopyObjectResult/>' : null)
    }
    const object = objects.get(key)
    if (!object) return refuse(404, 'NoSuchKey')
    if (headers['if-match'] && headers['if-match'] !== object.etag) return refuse(412, 'PreconditionFailed')
    const range = /^bytes=(\d+)-(\d+)$/.exec(headers.range ?? '')
    const served = { 'etag': object.etag, 'content-type': object.headers['content-type']! }
    if (!range) return new Response(object.bytes.slice(), { headers: served })
    const part = object.bytes.slice(Number(range[1]), Number(range[2]) + 1)
    if (part.byteLength === 0) return refuse(416, 'InvalidRange')
    return new Response(part, { status: 206, headers: { ...served, 'content-range': `bytes ${range[1]}-${Number(range[1]) + part.byteLength - 1}/${object.bytes.byteLength}` } })
  }
  vi.spyOn(globalThis, 'fetch').mockImplementation(answer as typeof fetch)
  return state
}
