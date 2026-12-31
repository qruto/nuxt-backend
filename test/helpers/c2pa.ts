// A minimal CBOR and JUMBF reader: enough to check the C2PA manifest store the
// package writes (src/convex/ai/provenance) without the native reader.

export type Cbor = number | string | boolean | null | Uint8Array | Cbor[] | Map<Cbor, Cbor> | { tag: number, value: Cbor }

export function decodeCbor(bytes: Uint8Array): Cbor {
  let at = 0
  const argument = (info: number): number => {
    if (info < 24) return info
    const size = 1 << (info - 24)
    let value = 0
    for (let i = 0; i < size; i++) value = value * 256 + bytes[at++]!
    return value
  }
  const read = (): Cbor => {
    const initial = bytes[at++]!
    const major = initial >> 5
    const info = initial & 0x1F
    if (major === 7) return info === 20 ? false : info === 21 ? true : null
    const value = argument(info)
    switch (major) {
      case 0: return value
      case 1: return -1 - value
      case 2: return bytes.slice(at, (at += value))
      case 3: return new TextDecoder().decode(bytes.slice(at, (at += value)))
      case 4: return Array.from({ length: value }, read)
      case 5: return new Map(Array.from({ length: value }, () => [read(), read()] as [Cbor, Cbor]))
      default: return { tag: value, value: read() }
    }
  }
  return read()
}

export interface C2paBox {
  type: string
  label?: string
  /** The bytes after the 8-byte header. */
  payload: Uint8Array
  children: C2paBox[]
}

export function readBoxes(bytes: Uint8Array): C2paBox[] {
  const boxes: C2paBox[] = []
  for (let at = 0; at < bytes.length;) {
    const length = new DataView(bytes.buffer, bytes.byteOffset + at).getUint32(0)
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
    const payload = bytes.subarray(at + 8, at + length)
    const box: C2paBox = { type, payload, children: [] }
    if (type === 'jumb') {
      box.children = readBoxes(payload)
      const description = box.children[0]!.payload
      const end = description.indexOf(0, 17)
      box.label = new TextDecoder().decode(description.subarray(17, end))
    }
    boxes.push(box)
    at += length
  }
  return boxes
}

export const child = (box: C2paBox, label: string): C2paBox => box.children.find(entry => entry.label === label)!
export const cborOf = (box: C2paBox) => decodeCbor(box.children[1]!.payload) as Map<Cbor, Cbor>

/** COSE's Sig_structure for a detached COSE_Sign1, as the signer built it. */
export function encodeSigStructure(protectedHeader: Uint8Array, payload: Uint8Array): Uint8Array {
  const head = (major: number, length: number) => length < 24 ? [major << 5 | length] : length < 256 ? [major << 5 | 24, length] : [major << 5 | 25, length >> 8, length & 0xFF]
  const text = new TextEncoder().encode('Signature1')
  return Uint8Array.from([...head(4, 4), ...head(3, text.length), ...text, ...head(2, protectedHeader.length), ...protectedHeader, ...head(2, 0), ...head(2, payload.length), ...payload])
}
