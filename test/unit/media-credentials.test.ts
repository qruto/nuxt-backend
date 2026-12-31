import { createHash } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { DIGITAL_SOURCE_TYPES, type FormatWriter } from '../../src/convex/ai/provenance/formats'
import { readCredentials, type SigningCredentials, writeManifest } from '../../src/convex/ai/provenance/manifest'
import { mediaWriterOf } from '../../src/convex/ai/provenance/media-formats'
import { TEST_SPEECH_WAV, TEST_VIDEO_MP4 } from '../../src/convex/ai/test-models'
import { generateProvenanceCredentials } from '../../src/provenance-keys'
import { type Cbor, cborOf, child, readBoxes } from '../helpers/c2pa'

// Content credentials as `ctx.storeMedia` writes them into a video or a
// sound (src/convex/ai/provenance/media-formats.ts). MP4, fast-start MP4, MOV, M4A, WAV
// and MP3 files made by ffmpeg were checked against the Content Authenticity
// Initiative's reader (c2pa-rs, through @contentauth/c2pa-node): signature
// validated, hashes matched, and the same sound and pictures decoded. This
// test holds the same properties without the native reader.

const text = (value: string) => new TextEncoder().encode(value)
const join = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts))
const u32 = (value: number) => Uint8Array.of(value >>> 24, (value >> 16) & 0xFF, (value >> 8) & 0xFF, value & 0xFF)
const box = (type: string, ...content: Uint8Array[]) => join(u32(8 + join(...content).length), text(type), ...content)
const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1')

const FTYP = box('ftyp', text('isom'), u32(0x200), text('isommp42'))
const SAMPLES = text('the samples of the film')
/** A `moov` whose one track finds its samples at `offset`, through a 32-bit or a 64-bit table. */
const moov = (offset: number, table: 'stco' | 'co64' = 'stco') =>
  box('moov', box('mvhd', u32(0)), box('trak', box('mdia', box('minf', box('stbl', box(table, u32(0), u32(1), ...(table === 'co64' ? [u32(0)] : []), u32(offset)))))))
const mdat = box('mdat', SAMPLES)
/** An MP4 with its index before its samples, as one made for the web has it. */
const fastStart = (table: 'stco' | 'co64' = 'stco') => join(FTYP, moov(FTYP.length + moov(0, table).length + 8, table), mdat)
const FRAME = Uint8Array.of(0xFF, 0xFB, 0x90, 0x64, ...new Uint8Array(40))

const sourceType = DIGITAL_SOURCE_TYPES.trainedAlgorithmicMedia
let credentials: SigningCredentials
beforeAll(async () => {
  const pair = generateProvenanceCredentials('Panels')
  credentials = await readCredentials(pair.privateKey, pair.certificate) as SigningCredentials
})

const writerOf = (bytes: Uint8Array): FormatWriter => mediaWriterOf(bytes)!
async function signed(bytes: Uint8Array) {
  const writer = writerOf(bytes)
  const marked = writer.addSourceType(bytes, sourceType)
  expect(latin1(marked)).toContain(`Iptc4xmpExt:DigitalSourceType="${sourceType}"`)
  expect(writer.addSourceType(marked, sourceType)).toEqual(marked)
  expect(writer.hasManifest(marked)).toBe(false)
  const { bytes: out, label } = await writeManifest(marked, writer, { generator: 'Panels', model: 'google/veo-3.1-fast', when: new Date(), sourceType }, credentials)
  expect(writer.hasManifest(out)).toBe(true)
  // The store is the first JUMBF superbox: four bytes of size, then its type.
  const at = latin1(out).indexOf('jumb') - 4
  const length = new DataView(out.buffer).getUint32(at)
  const assertions = child(child(readBoxes(out.subarray(at, at + length))[0]!, label), 'c2pa.assertions')
  return { out, assertions, at, length }
}

const sha256 = (...parts: Uint8Array[]) => createHash('sha256').update(join(...parts)).digest()
const boxesOf = (bytes: Uint8Array) => {
  const boxes: { type: string, at: number, bytes: Uint8Array }[] = []
  for (let at = 0; at < bytes.length;) {
    const size = new DataView(bytes.buffer, bytes.byteOffset).getUint32(at)
    boxes.push({ type: latin1(bytes.subarray(at + 4, at + 8)), at, bytes: bytes.subarray(at, at + size) })
    at += size
  }
  return boxes
}

describe('content credentials in a generated video', () => {
  it.each([['a 32-bit', 'stco'], ['a 64-bit', 'co64']] as const)('signs an MP4, and moves %s table of offsets with the samples it points at', async (_name, table) => {
    const { out, assertions } = await signed(fastStart(table))
    expect(boxesOf(out).map(({ type }) => type)).toEqual(['ftyp', 'uuid', 'moov', 'mdat', 'uuid'])
    const index = latin1(out).indexOf(table) + 12
    const offset = new DataView(out.buffer).getUint32(index + (table === 'co64' ? 4 : 0))
    expect(latin1(out.subarray(offset, offset + SAMPLES.length))).toBe(latin1(SAMPLES))

    // Each box but the store's own and the file type's, after its place in the file.
    const hash = cborOf(child(assertions, 'c2pa.hash.bmff.v3'))
    const hashed = boxesOf(out).filter(({ type }, i) => type !== 'ftyp' && i !== 1)
    expect(Buffer.from(hash.get('hash') as Uint8Array)).toEqual(sha256(...hashed.flatMap(entry => [u32(0), u32(entry.at), entry.bytes])))
    expect((hash.get('exclusions') as Array<Map<Cbor, Cbor>>).map(entry => entry.get('xpath'))).toEqual(['/uuid', '/ftyp', '/mfra', '/free', '/skip'])
    const action = (cborOf(child(assertions, 'c2pa.actions.v2')).get('actions') as Array<Map<Cbor, Cbor>>)[0]!
    expect(action.get('digitalSourceType')).toBe(sourceType)
    expect((action.get('softwareAgent') as Map<Cbor, Cbor>).get('name')).toBe('google/veo-3.1-fast')
  })

  it('leaves offsets that point before the store as they are', async () => {
    const early = join(FTYP, moov(4), mdat)
    const { out } = await signed(early)
    expect(new DataView(out.buffer).getUint32(latin1(out).indexOf('stco') + 12)).toBe(4)
  })

  it('names the size of a last box that ran to the end of the file, so the mark is not read as samples', () => {
    const open = join(FTYP, u32(0), text('mdat'), SAMPLES)
    const marked = writerOf(open).addSourceType(open, sourceType)
    expect(boxesOf(marked).map(({ type }) => type)).toEqual(['ftyp', 'mdat', 'uuid'])
  })

  it('adds the source type to the XMP a video has, and turns the old packet into free space', () => {
    const uuid = Uint8Array.of(0xBE, 0x7A, 0xCF, 0xCB, 0x97, 0xA9, 0x42, 0xE8, 0x9C, 0x71, 0x99, 0x94, 0x91, 0xE3, 0xAF, 0xAC)
    const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" dc:format="video/mp4"/></rdf:RDF></x:xmpmeta>'
    const video = join(FTYP, box('uuid', uuid, text(xmp)), mdat)
    const marked = writerOf(video).addSourceType(video, sourceType)
    expect(boxesOf(marked).map(({ type }) => type)).toEqual(['ftyp', 'free', 'mdat', 'uuid'])
    expect(latin1(boxesOf(marked)[3]!.bytes)).toContain('dc:format="video/mp4"')
  })

  it('refuses a manifest for a fragmented file, and a file cut short', async () => {
    const fragmented = join(FTYP, moov(0), box('moof', u32(0)), mdat)
    await expect(writeManifest(fragmented, writerOf(fragmented), { generator: 'Panels', when: new Date(), sourceType }, credentials)).rejects.toThrow('fragmented')
    const cut = fastStart().subarray(0, -4)
    expect(() => writerOf(cut).addSourceType(cut, sourceType)).toThrow('past the end')
  })

  it('writes into the file the test model answers with', async () => {
    const { out } = await signed(TEST_VIDEO_MP4)
    expect(boxesOf(out).map(({ type }) => type)).toEqual(['ftyp', 'uuid', 'mdat', 'uuid'])
  })
})

describe('content credentials in a generated sound', () => {
  /** The exclusion covers the store, and the hash every other byte. */
  const expectDataHash = ({ out, assertions }: Awaited<ReturnType<typeof signed>>, range: { start: number, length: number }) => {
    const hash = cborOf(child(assertions, 'c2pa.hash.data'))
    const [exclusion] = hash.get('exclusions') as Array<Map<Cbor, Cbor>>
    expect({ start: exclusion!.get('start'), length: exclusion!.get('length') }).toEqual(range)
    expect(Buffer.from(hash.get('hash') as Uint8Array)).toEqual(sha256(out.subarray(0, range.start), out.subarray(range.start + range.length)))
  }

  it('signs a WAV in a chunk after its sound', async () => {
    const result = await signed(TEST_SPEECH_WAV)
    // The chunk's header and data.
    expectDataHash(result, { start: result.at - 8, length: result.length + 8 })
    expect(latin1(result.out.subarray(8, 44))).toBe(latin1(TEST_SPEECH_WAV.subarray(8, 44)))
    expect(new DataView(result.out.buffer).getUint32(4, true)).toBe(result.out.length - 8)
  })

  it('gives a WAV that was streamed the sizes its server did not know', () => {
    const streamed = TEST_SPEECH_WAV.slice()
    streamed.fill(0xFF, 4, 8)
    streamed.fill(0xFF, 40, 44)
    const marked = writerOf(streamed).addSourceType(streamed, sourceType)
    expect(new DataView(marked.buffer).getUint32(4, true)).toBe(marked.length - 8)
    expect(new DataView(marked.buffer).getUint32(40, true)).toBe(80)
  })

  it('signs an MP3 with no tag, in a new one before its sound', async () => {
    const result = await signed(FRAME)
    expectDataHash(result, { start: result.at, length: result.length })
    expect(latin1(result.out.subarray(0, 4))).toBe('ID3\x04')
    expect(latin1(result.out).endsWith(latin1(FRAME))).toBe(true)
  })

  it.each([3, 4])('keeps the frames of an ID3v2.%i tag, and drops its padding', async (version) => {
    const title = join(text('TIT2'), u32(4), new Uint8Array(2), Uint8Array.of(3), text('Fox'))
    const tagged = join(text('ID3'), Uint8Array.of(version, 0, 0), u32(title.length + 20), title, new Uint8Array(20), FRAME)
    const result = await signed(tagged)
    expectDataHash(result, { start: result.at, length: result.length })
    expect(result.out[3]).toBe(version)
    expect(latin1(result.out)).toContain(latin1(title))
    const size = result.out.subarray(6, 10).reduce((sum, byte) => sum * 128 + byte, 0)
    expect(latin1(result.out.subarray(10 + size))).toBe(latin1(FRAME))
  })

  it('refuses an ID3 tag it can\'t rewrite', () => {
    const unsynchronised = join(text('ID3'), Uint8Array.of(4, 0, 0x80), u32(0), FRAME)
    expect(() => writerOf(unsynchronised).addSourceType(unsynchronised, sourceType)).toThrow('not rewritten')
    const long = join(text('ID3'), Uint8Array.of(4, 0, 0), u32(14), text('TIT2'), u32(99), new Uint8Array(6), FRAME)
    expect(() => writerOf(long).addSourceType(long, sourceType)).toThrow('past its tag')
  })
})

it('has no writer for a format with no place for a mark', () => {
  for (const other of [text('OggS\0\x02'), text('fLaC\0\0'), Uint8Array.of(0xFF, 0xF1, 0x50, 0x80), Uint8Array.of(0, 1, 0, 2)]) expect(mediaWriterOf(other)).toBeUndefined()
})
