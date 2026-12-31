/**
 * Where a manifest store and the XMP metadata go in a generated video or
 * sound: MP4, MOV and M4A (`uuid` boxes), WAV (a `C2PA` chunk, a `_PMX`
 * chunk) and MP3 (an ID3 `GEOB` frame, a `PRIV` frame). WebM, Ogg and raw
 * PCM have no place for a manifest in C2PA, and a FLAC's is an ID3 tag that
 * some players refuse, so those are kept as they are.
 */
import { concatBytes } from '../../core/bytes.js'
import { sniffContentType } from '../../data/files.js'
import { type FormatWriter, riff, riffChunk, riffChunks, riffStore, riffXmp, withSourceType } from './formats.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const text = (bytes: Uint8Array, at: number, length: number): string => String.fromCharCode(...bytes.subarray(at, at + length))
const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const matches = (bytes: Uint8Array, at: number, pattern: Uint8Array): boolean => at + pattern.length <= bytes.length && pattern.every((byte, i) => bytes[at + i] === byte)

// ── MP4, MOV, M4A (ISO base media) ──────────────────────────────────────────

/** The `uuid` box C2PA keeps a manifest store in, and the one XMP goes in. */
export const C2PA_UUID = Uint8Array.of(0xD8, 0xFE, 0xC3, 0xD6, 0x1B, 0x0E, 0x48, 0x3C, 0x92, 0x97, 0x58, 0x28, 0x87, 0x7E, 0xC4, 0x81)
const XMP_UUID = Uint8Array.of(0xBE, 0x7A, 0xCF, 0xCB, 0x97, 0xA9, 0x42, 0xE8, 0x9C, 0x71, 0x99, 0x94, 0x91, 0xE3, 0xAF, 0xAC)

/** A box of an ISO base media file: its type, where it is, and where its content starts. */
interface BmffBox { type: string, at: number, body: number, end: number }

/** The boxes of `bytes` from `at` on. Throws on one that runs past the end. */
export function bmffBoxes(bytes: Uint8Array, at = 0, until = bytes.length): BmffBox[] {
  const view = viewOf(bytes)
  const boxes: BmffBox[] = []
  while (at + 8 <= until) {
    const short = view.getUint32(at)
    // A size of 1 is followed by a 64-bit one; 0 runs to the end of the file.
    const size = short === 1 ? Number(view.getBigUint64(at + 8)) : short === 0 ? until - at : short
    const body = at + (short === 1 ? 16 : 8)
    if (at + size > until || at + size < body) throw new RangeError('MP4: a box runs past the end of the file.')
    boxes.push({ type: text(bytes, at + 4, 4), at, body, end: at + size })
    at += size
  }
  return boxes
}

const isUuid = (bytes: Uint8Array, box: BmffBox, uuid: Uint8Array): boolean => box.type === 'uuid' && matches(bytes, box.body, uuid)

/** Whether the manifest's hash covers a top-level box: every one but its own and those C2PA leaves out. */
export const isHashedBox = (bytes: Uint8Array, box: BmffBox): boolean => !['ftyp', 'mfra', 'free', 'skip'].includes(box.type) && !isUuid(bytes, box, C2PA_UUID)

/** A `uuid` box: the kind C2PA and XMP each have one of. */
function uuidBox(...content: Uint8Array[]): Uint8Array {
  const box = concatBytes([new Uint8Array(4), encoder.encode('uuid'), ...content])
  viewOf(box).setUint32(0, box.length)
  return box
}

/** The boxes that lead to a track's chunk offsets. */
const OFFSET_PATH = new Set(['trak', 'mdia', 'minf', 'stbl'])

/** Move the offsets of one table (32-bit in `stco`, 64-bit in `co64`) at or past `from` by `by`. */
function moveTable(view: DataView, { type, body }: BmffBox, from: number, by: number): void {
  const count = view.getUint32(body + 4)
  for (let entry = 0; entry < count; entry++) {
    const place = body + 8 + entry * (type === 'co64' ? 8 : 4)
    const offset = type === 'co64' ? Number(view.getBigUint64(place)) : view.getUint32(place)
    if (offset < from) continue
    if (type === 'co64') view.setBigUint64(place, BigInt(offset + by))
    else view.setUint32(place, offset + by)
  }
}

/** Move every chunk offset at or past `from` by `by`, in a `moov` box of its own copy: the samples it points at moved with it. */
function moveOffsets(moov: Uint8Array, at: number, end: number, from: number, by: number): void {
  for (const box of bmffBoxes(moov, at, end)) {
    if (OFFSET_PATH.has(box.type)) moveOffsets(moov, box.body, box.end, from, by)
    else if (box.type === 'stco' || box.type === 'co64') moveTable(viewOf(moov), box, from, by)
  }
}

const bmff: FormatWriter = {
  binding: 'bmff',
  hasManifest: bytes => bmffBoxes(bytes).some(box => isUuid(bytes, box, C2PA_UUID)),
  addSourceType: (bytes, sourceType) => {
    const boxes = bmffBoxes(bytes)
    const existing = boxes.find(box => isUuid(bytes, box, XMP_UUID))
    const xmp = existing ? decoder.decode(bytes.subarray(existing.body + 16, existing.end)) : null
    const merged = withSourceType(xmp, sourceType)
    if (merged === null || merged === xmp) return bytes
    // At the end, where it moves no sample: an earlier packet's box becomes free space.
    const out = concatBytes([bytes, uuidBox(XMP_UUID, encoder.encode(merged))])
    if (existing) out.set(encoder.encode('free'), existing.at + 4)
    // A last box that ran to the end of the file gets the size it has.
    const last = boxes.at(-1)!
    if (viewOf(bytes).getUint32(last.at) === 0) viewOf(out).setUint32(last.at, last.end - last.at)
    return out
  },
  insertStore: (bytes, store) => {
    const boxes = bmffBoxes(bytes)
    // A fragmented file names its samples from each fragment, in ways a player may read from the file's start.
    if (boxes.some(box => box.type === 'moof')) throw new Error('MP4: a fragmented file takes no manifest here.')
    const start = boxes[0]!.type === 'ftyp' ? boxes[0]!.end : 0
    // Version and flags, the box's purpose, and where a Merkle tree would start: none.
    const container = uuidBox(C2PA_UUID, new Uint8Array(4), encoder.encode('manifest\0'), new Uint8Array(8), store)
    const after = boxes.filter(box => box.at >= start).map((box) => {
      if (box.type !== 'moov') return bytes.subarray(box.at, box.end)
      const moov = bytes.slice(box.at, box.end)
      moveOffsets(moov, box.body - box.at, moov.length, start, container.length)
      return moov
    })
    return { before: [bytes.subarray(0, start)], container, after }
  },
}

// ── WAV ─────────────────────────────────────────────────────────────────────

const wav: FormatWriter = {
  ...riffStore('WAVE'),
  addSourceType: (bytes, sourceType) => {
    // Written anew: speech sent while it is made names a length its server did not know yet.
    const chunks = riffChunks(bytes)
    const { existing, merged } = riffXmp(chunks, '_PMX', sourceType)
    const kept = chunks.filter(chunk => merged === null || chunk !== existing).map(chunk => riffChunk(chunk.type, chunk.data))
    return riff('WAVE', merged === null ? kept : [...kept, riffChunk('_PMX', encoder.encode(merged))])
  },
}

// ── MP3 ─────────────────────────────────────────────────────────────────────

/** A frame of an ID3 tag, and its bytes with their header. */
interface Id3Frame { id: string, data: Uint8Array, frame: Uint8Array }

/** An ID3 tag's version, its frames, and the sound that follows. */
interface Id3Tag { version: 3 | 4, frames: Id3Frame[], sound: Uint8Array }

/** Four bytes of seven bits each, as ID3 writes a size. */
const syncsafe = (size: number): Uint8Array => Uint8Array.of((size >> 21) & 0x7F, (size >> 14) & 0x7F, (size >> 7) & 0x7F, size & 0x7F)
const fromSyncsafe = (bytes: Uint8Array, at: number): number => (bytes[at]! << 21) | (bytes[at + 1]! << 14) | (bytes[at + 2]! << 7) | bytes[at + 3]!

/** Read an MP3's tag; a file with none reads as an empty ID3v2.4 one. Throws on a tag written in a way only an editor uses. */
function readId3(bytes: Uint8Array): Id3Tag {
  if (text(bytes, 0, 3) !== 'ID3') return { version: 4, frames: [], sound: bytes }
  const version = bytes[3]!
  if ((version !== 3 && version !== 4) || bytes[5] !== 0) throw new Error('MP3: an ID3 tag of a kind that is not rewritten here.')
  const end = 10 + fromSyncsafe(bytes, 6)
  const frames: Id3Frame[] = []
  // Zeros after the last frame are padding.
  for (let at = 10; at + 10 <= end && bytes[at] !== 0;) {
    const size = version === 4 ? fromSyncsafe(bytes, at + 4) : viewOf(bytes).getUint32(at + 4)
    const next = at + 10 + size
    if (next > end) throw new RangeError('MP3: an ID3 frame runs past its tag.')
    frames.push({ id: text(bytes, at, 4), data: bytes.subarray(at + 10, next), frame: bytes.subarray(at, next) })
    at = next
  }
  return { version, frames, sound: bytes.subarray(end) }
}

function id3FrameHeader(version: 3 | 4, id: string, length: number): Uint8Array {
  const size = version === 4 ? syncsafe(length) : Uint8Array.of((length >>> 24) & 0xFF, (length >> 16) & 0xFF, (length >> 8) & 0xFF, length & 0xFF)
  return concatBytes([encoder.encode(id), size, new Uint8Array(2)])
}

const id3Frame = (version: 3 | 4, id: string, data: Uint8Array): Uint8Array => concatBytes([id3FrameHeader(version, id, data.length), data])

const id3Header = (version: 3 | 4, size: number): Uint8Array => concatBytes([encoder.encode('ID3'), Uint8Array.of(version, 0, 0), syncsafe(size)])

const XMP_OWNER = 'XMP\0'
const C2PA_OBJECT = 'application/c2pa\0'

const mp3: FormatWriter = {
  binding: 'data',
  // The first byte of the frame is its text's encoding, then its MIME type.
  hasManifest: bytes => readId3(bytes).frames.some(({ id, data }) => id === 'GEOB' && text(data, 1, C2PA_OBJECT.length) === C2PA_OBJECT),
  addSourceType: (bytes, sourceType) => {
    const { version, frames, sound } = readId3(bytes)
    const existing = frames.find(({ id, data }) => id === 'PRIV' && text(data, 0, XMP_OWNER.length) === XMP_OWNER)
    const xmp = existing ? decoder.decode(existing.data.subarray(XMP_OWNER.length)) : null
    const merged = withSourceType(xmp, sourceType)
    if (merged === null || merged === xmp) return bytes
    const kept = [...frames.filter(entry => entry !== existing).map(({ frame }) => frame), id3Frame(version, 'PRIV', concatBytes([encoder.encode(XMP_OWNER), encoder.encode(merged)]))]
    return concatBytes([id3Header(version, kept.reduce((sum, frame) => sum + frame.length, 0)), ...kept, sound])
  },
  insertStore: (bytes, store) => {
    const { version, frames, sound } = readId3(bytes)
    // The first byte is the encoding of the frame's text. C2PA leaves out the store alone, so the frame's header and text are hashed with the rest.
    const opening = concatBytes([Uint8Array.of(3), encoder.encode(`${C2PA_OBJECT}c2pa\0c2pa manifest store\0`)])
    const frameHeader = id3FrameHeader(version, 'GEOB', opening.length + store.length)
    const kept = frames.map(({ frame }) => frame)
    const size = frameHeader.length + opening.length + store.length + kept.reduce((sum, frame) => sum + frame.length, 0)
    return { before: [id3Header(version, size), frameHeader, opening], container: store, after: [...kept, sound] }
  },
}

/** The writer of each video and audio type that takes a mark, by the type read from a file's bytes. */
const MEDIA_WRITERS: Readonly<Record<string, FormatWriter>> = {
  'video/mp4': bmff,
  'video/quicktime': bmff,
  'audio/mp4': bmff,
  'audio/wav': wav,
  'audio/mpeg': mp3,
}

/** The writer of a video's or a sound's format, read from its bytes; `undefined` for one that takes no mark. */
export function mediaWriterOf(bytes: Uint8Array): FormatWriter | undefined {
  return MEDIA_WRITERS[sniffContentType(bytes) ?? '']
}
