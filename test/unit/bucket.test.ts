import { describe, expect, it } from 'vitest'
import { bucketOf, objectUrl, presign, regionOf, servedHeaders, uploadRequest } from '../../src/convex/data/bucket'
import { allowPackageSources } from '../../src/runtime/server/csp'
import { MAX_SIGNED_URL_TTL } from '../../src/convex/data/files'

// The storage bucket's requests: the signature against Amazon's own worked
// example, the URLs a page gets, and the policy that lets a page use them.

const ENV = { STORAGE_ENDPOINT: 'https://account.r2.cloudflarestorage.com/', STORAGE_BUCKET: 'acme-files', STORAGE_ACCESS_KEY_ID: 'id', STORAGE_SECRET_ACCESS_KEY: 'secret' }

describe('a presigned URL', () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
  it('is signed as in Amazon\'s documentation', async () => {
    const url = await presign({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: {},
      region: 'us-east-1',
      // In two parts, or a secret scanner takes Amazon's made-up key for a real one.
      accessKeyId: ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      at: Date.UTC(2013, 4, 24),
    }, 86400)
    expect(new URL(url).searchParams.get('X-Amz-Signature')).toBe('aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404')
  })

  it('is the same one for the same expiry, and works until then', async () => {
    const bucket = bucketOf(ENV)!
    const expires = Date.UTC(2027, 0, 8)
    const url = await objectUrl(bucket, 'files/one', expires)
    expect(await objectUrl(bucket, 'files/one', expires)).toBe(url)
    const { origin, pathname, searchParams } = new URL(url)
    expect(origin + pathname).toBe('https://account.r2.cloudflarestorage.com/acme-files/files/one')
    expect(searchParams.get('X-Amz-Date')).toBe('20270101T000000Z')
    expect(Number(searchParams.get('X-Amz-Expires')) * 1000).toBe(MAX_SIGNED_URL_TTL)
  })

  it('takes a file of one size, once, and never as a page', async () => {
    const { url, headers } = await uploadRequest(bucketOf(ENV)!, 'uploads/one', { size: 9_000_000 })
    expect(new URL(url).searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host;if-none-match')
    expect(headers).toEqual({ 'content-type': 'application/octet-stream', 'if-none-match': '*' })
  })
})

describe('the bucket', () => {
  it('is named by all four variables, or not at all', () => {
    expect(bucketOf(ENV)).toEqual({ endpoint: 'https://account.r2.cloudflarestorage.com', name: 'acme-files', accessKeyId: 'id', secretAccessKey: 'secret' })
    for (const name of Object.keys(ENV)) expect(bucketOf({ ...ENV, [name]: ' ' }), name).toBeNull()
  })

  it('has the region its endpoint names, and R2 has one', () => {
    expect(regionOf('https://account.r2.cloudflarestorage.com')).toBe('auto')
    expect(regionOf('https://account.eu.r2.cloudflarestorage.com')).toBe('auto')
    expect(regionOf('https://s3.eu-central-1.amazonaws.com')).toBe('eu-central-1')
    expect(regionOf('https://s3.us-gov-west-1.amazonaws.com')).toBe('us-gov-west-1')
  })

  it('shows pictures, video and sound in the page, and downloads the rest', () => {
    expect(servedHeaders('video/mp4')['content-disposition']).toBe('inline')
    for (const type of ['text/html', 'image/svg+xml', 'application/pdf']) expect(servedHeaders(type)['content-disposition'], type).toBe('attachment')
  })
})

describe('the security policy', () => {
  it('lets a page send files to the bucket and show them from it, and nothing else', () => {
    const policy: Record<string, unknown> = { 'connect-src': ['\'self\''], 'img-src': ['\'self\''], 'media-src': ['\'self\''], 'script-src': ['\'self\''] }
    allowPackageSources(policy, {}, { bucketEndpoint: ENV.STORAGE_ENDPOINT })
    const origin = 'https://account.r2.cloudflarestorage.com'
    expect(policy).toEqual({ 'connect-src': ['\'self\'', origin], 'img-src': ['\'self\'', origin], 'media-src': ['\'self\'', origin], 'script-src': ['\'self\''] })
  })
})
