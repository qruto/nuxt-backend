/**
 * `value` cut to `limit` UTF-16 units, never between the halves of a
 * surrogate pair: Convex refuses to store half of one.
 *
 * @internal
 */
export function clip(value: string, limit: number): string {
  if (value.length <= limit) return value
  const last = value.charCodeAt(limit - 1)
  return value.slice(0, last >= 0xD800 && last <= 0xDBFF ? limit - 1 : limit)
}
