/**
 * The body of a request or an answer as text, or `null` when it is over
 * `max` bytes: refused on a declared `Content-Length` before anything is
 * read, and otherwise counted as it streams in (a chunked body, or one that
 * understated its length), the read cancelled the moment the count passes
 * the cap, so no more than the cap is ever held.
 */
export async function readCapped({ headers, body }: Pick<Request | Response, 'headers' | 'body'>, max: number): Promise<string | null> {
  const declared = Number(headers.get('content-length') ?? Number.NaN)
  if (Number.isFinite(declared) && declared > max) return null
  if (!body) return ''
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    total += read.value.byteLength
    if (total > max) {
      await reader.cancel()
      return null
    }
    chunks.push(read.value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}
