import { type FileHandle, open } from 'node:fs/promises'
import { pipeline } from 'node:stream'
import { crc32, createInflateRaw } from 'node:zlib'

// What `convex export` writes, read without unpacking it: a ZIP with a
// `<table>/documents.jsonl` for each table, a component's under
// `_components/<name>/`, and with files a `_storage/` beside the tables of
// whichever keeps them. The names and the sizes
// come from the directory at the ZIP's end, which one that was cut off lacks,
// and each file read is held to its checksum. The archive may be larger than
// memory, so a file in it is read as a stream.

/** One file in the ZIP. */
interface ZipEntry {
  name: string
  /** 0 is stored as it is, 8 is deflated: the two Convex may write. */
  method: number
  crc: number
  /** Its bytes in the ZIP, and where its header starts. */
  compressed: number
  offset: number
}

/** A table of a snapshot: `strips`, or a component's as `backend/user`. */
export interface SnapshotTable {
  /** The table's name, a component's behind the component's: `backend/user`. */
  name: string
  /** How many documents it holds. */
  rows: number
}

/** A snapshot that cannot be read: cut off, damaged, or no ZIP at all. */
export class UnreadableSnapshot extends Error {
  override name = 'UnreadableSnapshot'
}

const END = 0x06054B50
const END_64 = 0x06064B50
const END_64_LOCATOR = 0x07064B50
const DIRECTORY = 0x02014B50
const LOCAL = 0x04034B50
/** What a 32-bit field holds when the number is in the ZIP64 field instead. */
const IN_ZIP64 = 0xFFFFFFFF
/** The end record, with the longest comment it may carry. */
const LONGEST_END = 22 + 0xFFFF
/** How much of a file is read at once. */
const PART = 256 * 1024

async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, position)
  if (bytesRead < length) throw new UnreadableSnapshot('it ends too soon')
  return buffer
}

/** The bytes from `position` on, a part at a time. A stream of the file's own would leave a listener on it for each table. */
async function* bytesAt(file: FileHandle, position: number, length: number): AsyncGenerator<Buffer> {
  for (let at = 0; at < length; at += PART) yield await readAt(file, position + at, Math.min(PART, length - at))
}

/** Where the directory starts, and its length in bytes. */
async function directoryOf(file: FileHandle): Promise<{ offset: number, length: number }> {
  const { size } = await file.stat()
  const tail = await readAt(file, Math.max(0, size - LONGEST_END), Math.min(size, LONGEST_END))
  let at = tail.length - 22
  while (at >= 0 && tail.readUInt32LE(at) !== END) at--
  if (at < 0) throw new UnreadableSnapshot('it is no ZIP, or was cut off')
  if (at >= 20 && tail.readUInt32LE(at - 20) === END_64_LOCATOR) {
    const end = await readAt(file, Number(tail.readBigUInt64LE(at - 12)), 56)
    if (end.readUInt32LE(0) !== END_64) throw new UnreadableSnapshot('its directory is damaged')
    return { length: Number(end.readBigUInt64LE(40)), offset: Number(end.readBigUInt64LE(48)) }
  }
  return { length: tail.readUInt32LE(at + 12), offset: tail.readUInt32LE(at + 16) }
}

/** The numbers of an entry's ZIP64 field: those of its size, its size in the ZIP and its offset that did not fit, in that order. */
function zip64Numbers(extra: Buffer): number[] {
  for (let at = 0; at + 4 <= extra.length; at += 4 + extra.readUInt16LE(at + 2)) {
    if (extra.readUInt16LE(at) !== 1) continue
    const field = extra.subarray(at + 4, at + 4 + extra.readUInt16LE(at + 2))
    return Array.from({ length: Math.floor(field.length / 8) }, (_, index) => Number(field.readBigUInt64LE(index * 8)))
  }
  return []
}

/** Every file in the ZIP, by its directory. */
async function entriesOf(file: FileHandle): Promise<ZipEntry[]> {
  const { offset, length } = await directoryOf(file)
  const directory = await readAt(file, offset, length)
  const entries: ZipEntry[] = []
  for (let at = 0; at < directory.length;) {
    if (at + 46 > directory.length || directory.readUInt32LE(at) !== DIRECTORY) throw new UnreadableSnapshot('its directory is damaged')
    const nameEnd = at + 46 + directory.readUInt16LE(at + 28)
    const extraEnd = nameEnd + directory.readUInt16LE(at + 30)
    const large = zip64Numbers(directory.subarray(nameEnd, extraEnd))
    const [, compressed, start] = [24, 20, 42].map((field) => {
      const value = directory.readUInt32LE(at + field)
      return value === IN_ZIP64 ? large.shift() ?? value : value
    })
    entries.push({ name: directory.toString('utf8', at + 46, nameEnd), method: directory.readUInt16LE(at + 10), crc: directory.readUInt32LE(at + 16), compressed: compressed!, offset: start! })
    at = extraEnd + directory.readUInt16LE(at + 32)
  }
  return entries
}

/** The bytes inflated. An error reaches the loop that reads them. A loop left early stops both streams, which only the callback hears of: unheard, it would end the command. */
const inflated = (raw: AsyncIterable<Buffer>): AsyncIterable<Buffer> => pipeline(raw, createInflateRaw(), () => {})

/** A file's bytes in the ZIP, inflated: held to the checksum the directory gives once they are all read. */
async function* contentOf(file: FileHandle, entry: ZipEntry): AsyncGenerator<Buffer> {
  const header = await readAt(file, entry.offset, 30)
  if (header.readUInt32LE(0) !== LOCAL || (entry.method !== 0 && entry.method !== 8)) throw new UnreadableSnapshot(`${entry.name} is damaged`)
  if (entry.compressed === 0) return
  const raw = bytesAt(file, entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), entry.compressed)
  let crc = 0
  try {
    const content: AsyncIterable<Buffer> = entry.method === 0 ? raw : inflated(raw)
    for await (const chunk of content) {
      crc = crc32(chunk, crc)
      yield chunk
    }
  }
  catch (error) {
    throw error instanceof UnreadableSnapshot ? error : new UnreadableSnapshot(`${entry.name} is damaged`)
  }
  if (crc !== entry.crc) throw new UnreadableSnapshot(`${entry.name} is damaged`)
}

/** The path of a table's documents, and its name: `_components/backend/user` is `backend/user`. Convex's own tables, which start with `_`, are none. */
function tableOf(path: string): string | undefined {
  const table = /^(.+)\/documents\.jsonl$/.exec(path)?.[1]?.replaceAll(/(^|\/)_components\//g, '$1')
  return table && !/(?:^|\/)_[^/]*$/.test(table) ? table : undefined
}

/** A snapshot open for reading. */
export interface Snapshot {
  /** Its tables that hold something, by name, each document of them read once. */
  tables: () => Promise<SnapshotTable[]>
  /** The files people uploaded that it holds. */
  files: number
  /** Whether it was made with files, even if there were none. */
  withFiles: boolean
  /** A table's documents, one at a time. None when the snapshot lacks the table. */
  documents: (table: string) => AsyncIterable<Record<string, unknown>>
}

/** Open the ZIP at `path` for as long as `work` runs. Throws {@link UnreadableSnapshot} when it cannot be read. */
export async function withSnapshot<T>(path: string, work: (snapshot: Snapshot) => Promise<T>): Promise<T> {
  const file = await open(path)
  try {
    const entries = await entriesOf(file)
    const documents = new Map(entries.flatMap(entry => tableOf(entry.name) ? [[tableOf(entry.name)!, entry] as const] : []))
    const stored = entries.filter(entry => /(?:^|\/)_storage\//.test(entry.name))
    return await work({
      tables: async () => {
        const tables: SnapshotTable[] = []
        for (const [name, entry] of documents) {
          const rows = await countLines(contentOf(file, entry))
          if (rows > 0) tables.push({ name, rows })
        }
        return tables.sort((a, b) => a.name.localeCompare(b.name))
      },
      files: stored.filter(entry => !/\/$|\/documents\.jsonl$/.test(entry.name)).length,
      withFiles: stored.length > 0,
      documents: async function* (table) {
        const entry = documents.get(table)
        if (entry) yield* documentsIn(contentOf(file, entry))
      },
    })
  }
  finally {
    await file.close()
  }
}

/** The lines that hold a document: every one ends with a line break. */
async function countLines(content: AsyncIterable<Buffer>): Promise<number> {
  let lines = 0
  for await (const chunk of content) for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, at + 1)) lines++
  return lines
}

/** Each document, from its line. */
async function* documentsIn(content: AsyncIterable<Buffer>): AsyncGenerator<Record<string, unknown>> {
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of content) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n')
    rest = lines.pop()!
    for (const line of lines) if (line.trim()) yield JSON.parse(line) as Record<string, unknown>
  }
  if (rest.trim()) yield JSON.parse(rest) as Record<string, unknown>
}
