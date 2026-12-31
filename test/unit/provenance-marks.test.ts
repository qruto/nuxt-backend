import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DIGITAL_SOURCE_TYPES, FORMAT_WRITERS } from '../../src/convex/ai/provenance/formats'
import { readCredentials, type SigningCredentials, type Stamper, writeManifest } from '../../src/convex/ai/provenance/manifest'
import { stamperOf } from '../../src/convex/ai/provenance/timestamp'
import { type Watermark, watermarksItself, withWatermark } from '../../src/convex/ai/provenance/watermark'
import { sniffContentType } from '../../src/convex/data/files'
import { generateProvenanceCredentials } from '../../src/provenance-keys'
import { type Cbor, child, decodeCbor, readBoxes } from '../helpers/c2pa'

// The time stamp in a manifest's signature, and the watermark beside it. A
// real authority's token was checked in the same place with the Content
// Authenticity Initiative's reader (c2pa-rs): `timeStamp.validated`, for a
// PNG, a JPEG and an MP4. Here an authority's answer is its frame alone.

const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
const facts = { generator: 'Panels', when: new Date('2026-12-31T12:00:00Z'), sourceType: DIGITAL_SOURCE_TYPES.trainedAlgorithmicMedia }

const der = (tag: number, ...parts: Uint8Array[]): Uint8Array => {
  const content = Buffer.concat(parts)
  return Buffer.concat([Buffer.from([tag, 0x82, content.length >> 8, content.length & 0xFF]), content])
}
/** A TimeStampResp: its status, and a token that holds `hash`, `size` bytes over it. */
const answer = (hash: Uint8Array, { status = 0, size = 3000 } = {}) =>
  der(0x30, der(0x30, der(0x02, Buffer.from([status]))), ...(status > 1 ? [] : [der(0x30, der(0x04, hash), der(0x04, new Uint8Array(size)))]))

const fetchMock = vi.fn<(url: string, init: { body: Uint8Array, headers: Record<string, string> }) => Promise<Response>>()
const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
let credentials: SigningCredentials
let authority = 0
/** An authority of the test's own: one that failed is left alone for a while. */
const authorityUrl = () => `https://tsa-${++authority}.test`

beforeEach(async () => {
  const pair = generateProvenanceCredentials('Panels')
  credentials = await readCredentials(pair.privateKey, pair.certificate) as SigningCredentials
  vi.stubGlobal('fetch', fetchMock)
  // The request's last 35 bytes: the hash, then `certReq`.
  fetchMock.mockImplementation(async (_url, { body }) => new Response(answer(body.slice(24, 56)) as Uint8Array<ArrayBuffer>))
})
afterEach(() => {
  fetchMock.mockReset()
  warn.mockClear()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

/** The COSE signature's parts in a signed PNG. */
async function signatureOf(stamp?: Stamper) {
  const { bytes, label } = await writeManifest(PNG, FORMAT_WRITERS['image/png'], facts, credentials, stamp)
  const at = Buffer.from(bytes).indexOf('caBX') + 4
  const length = new DataView(bytes.buffer, bytes.byteOffset + at - 8).getUint32(0)
  const store = readBoxes(bytes.subarray(at, at + length))[0]!
  const cose = decodeCbor(child(child(store, label), 'c2pa.signature').children[1]!.payload) as { value: Cbor[] }
  const [protectedHeader, header, , signature] = cose.value as [Uint8Array, Map<string, Cbor>, null, Uint8Array]
  return { protectedHeader, header, signature, size: bytes.length }
}

describe('the time stamp of a manifest', () => {
  it('is the authority\'s token over the countersignature, asked for with a hash alone', async () => {
    const url = authorityUrl()
    const { protectedHeader, header, signature } = await signatureOf(stamperOf(url))
    const [asked, { body, headers }] = fetchMock.mock.calls[0]!
    expect(asked).toBe(url)
    expect(headers['Content-Type']).toBe('application/timestamp-query')
    expect(body).toHaveLength(59)
    const bstr = (bytes: Uint8Array) => Buffer.concat([bytes.length < 256 ? Buffer.from([0x58, bytes.length]) : Buffer.from([0x59, bytes.length >> 8, bytes.length & 0xFF]), bytes])
    const countersigned = Buffer.concat([Buffer.from([0x84, 0x70]), Buffer.from('CounterSignature'), bstr(protectedHeader), Buffer.from([0x40]), bstr(bstr(signature))])
    const hash = createHash('sha256').update(countersigned).digest()
    expect(Buffer.from(body.slice(24, 56))).toEqual(hash)
    const [token] = (header.get('sigTst2') as Map<string, Cbor>).get('tstTokens') as Array<Map<string, Cbor>>
    expect(Buffer.from(token!.get('val') as Uint8Array).includes(hash)).toBe(true)
    expect(warn).not.toHaveBeenCalled()
  })

  it('leaves the manifest as long with a token, a small one or none, and asks for no room when nothing stamps', async () => {
    const stamped = await signatureOf(stamperOf(authorityUrl()))
    fetchMock.mockImplementationOnce(async (_url, { body }) => new Response(answer(body.slice(24, 56), { size: 1 }) as Uint8Array<ArrayBuffer>))
    const small = await signatureOf(stamperOf(authorityUrl()))
    const none = await signatureOf(async () => null)
    expect([small.size, none.size]).toEqual([stamped.size, stamped.size])
    expect([...none.header.keys()]).toEqual(['pad'])
    const plain = await signatureOf()
    expect(plain.header.size).toBe(0)
    expect(plain.size).toBeLessThan(stamped.size - 10_000)
  })

  it.each([
    ['an error', async () => new Response(null, { status: 503 })],
    ['a refusal', async () => new Response(answer(new Uint8Array(32), { status: 2 }) as Uint8Array<ArrayBuffer>)],
    ['a token for something else', async () => new Response(answer(new Uint8Array(32)) as Uint8Array<ArrayBuffer>)],
    ['no such answer', async () => new Response('<html>')],
    ['a token too large to keep', async (_url: string, { body }: { body: Uint8Array }) => new Response(answer(body.slice(24, 56), { size: 11_000 }) as Uint8Array<ArrayBuffer>)],
  ])('is left out after %s, and the authority is left alone for five minutes', async (_name, answered) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const url = authorityUrl()
      fetchMock.mockImplementation(answered)
      expect([...(await signatureOf(stamperOf(url))).header.keys()]).toEqual(['pad'])
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('ai.provenance_unstamped'), expect.any(Error))
      await signatureOf(stamperOf(url))
      expect(fetchMock).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(5 * 60 * 1000)
      await signatureOf(stamperOf(url))
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(warn).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('comes from DigiCert in the cloud, and from nobody in a test, on this machine or when turned off', () => {
    vi.stubEnv('CONVEX_CLOUD_URL', undefined)
    expect(stamperOf(undefined)).toBeUndefined()
    vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:3210')
    expect(stamperOf(undefined)).toBeUndefined()
    vi.stubEnv('CONVEX_CLOUD_URL', 'https://happy-otter-123.convex.cloud')
    expect(stamperOf(undefined)).toBeTypeOf('function')
    expect(stamperOf(false)).toBeUndefined()
  })
})

describe('the watermark of a generated file', () => {
  const ctx = {} as Parameters<Watermark>[0]
  const run = (watermark: Watermark | undefined, model?: string) => withWatermark(ctx, watermark, { bytes: PNG, type: 'image/png', ...(model ? { model } : {}) }, sniffContentType)

  it.each([
    ['google/gemini-3.1-flash-image-preview', true],
    ['google/imagen-4.0-generate-001', true],
    ['google/veo-3.1-generate-preview', true],
    ['google/gemini-3-pro', false],
    ['openai/gpt-image-2', true],
    ['openai/gpt-image-1', false],
    ['openai/gpt-image-1.5', false],
    ['openai/gpt-image-1-mini', false],
    ['openai/gpt-4o-mini-tts', true],
    ['openai/sora-2', false],
    ['elevenlabs/eleven_v3', true],
    ['bfl/flux-2-pro', false],
    [undefined, false],
  ])('is %s\'s own: %s', (model, expected) => {
    expect(watermarksItself(model)).toBe(expected)
  })

  it('is the hook\'s, which gets the file, its type and its model', async () => {
    const marked = new Uint8Array([...PNG, 0])
    const watermark = vi.fn<Watermark>(async () => marked)
    expect(await run(watermark, 'bfl/flux-2-pro')).toBe(marked)
    expect(watermark).toHaveBeenCalledWith(ctx, { bytes: PNG, type: 'image/png', model: 'bfl/flux-2-pro' })
    expect(warn).not.toHaveBeenCalled()
  })

  it('leaves the file as it is when the hook throws or answers something else, and says so', async () => {
    const failed = new Error('down')
    expect(await run(async () => {
      throw failed
    })).toBe(PNG)
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('ai.provenance_single_layer'), failed)
    expect(await run(async () => new TextEncoder().encode('no image'))).toBe(PNG)
    expect(await run(async () => 'no bytes' as never)).toBe(PNG)
  })

  it('is missed once for each model that puts none in, and never for one that does', async () => {
    await run(undefined, 'google/imagen-4.0-generate-001')
    expect(warn).not.toHaveBeenCalled()
    await run(undefined, 'bfl/flux-2-pro')
    await run(undefined, 'bfl/flux-2-pro')
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/ai\.provenance_single_layer: A file made by bfl\/flux-2-pro/))
  })
})
