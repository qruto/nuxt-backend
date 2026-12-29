/**
 * `value` cut to `limit` UTF-16 units, never between the halves of a
 * surrogate pair (an emoji is one): half a pair is not valid Unicode, and
 * the platform refuses a string that holds one.
 */
export function clip(value: string, limit: number): string {
  if (value.length <= limit) return value
  const last = value.charCodeAt(limit - 1)
  return value.slice(0, last >= 0xD800 && last <= 0xDBFF ? limit - 1 : limit)
}
