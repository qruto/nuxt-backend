const IPV6_GROUP = /^[0-9a-f]{1,4}$/i

/** An IPv4 address written in an IPv6 one's last 32 bits, as two groups. */
function embeddedV4(part: string): string[] | null {
  const octets = part.split('.').map(Number)
  if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null
  return [((octets[0]! << 8) | octets[1]!).toString(16), ((octets[2]! << 8) | octets[3]!).toString(16)]
}

/** One side of an IPv6 address's `::`, as its groups; `null` when one is no group. */
function ipv6Side(side: string, last: boolean): string[] | null {
  if (!side) return []
  const parts = side.split(':')
  const tail = parts.at(-1)!
  const v4 = last && tail.includes('.') ? embeddedV4(tail) : null
  if (v4) parts.splice(-1, 1, ...v4)
  return parts.every(part => IPV6_GROUP.test(part)) ? parts : null
}

/**
 * An IPv6 address's eight groups, each lower-case with no leading zeros, `::`
 * expanded and an embedded IPv4 tail read as two: every spelling of one
 * address gives the same groups. `null` for one that is no IPv6 address.
 *
 * @internal
 */
export function ipv6Groups(ip: string): string[] | null {
  const halves = ip.replace(/%.*$/, '').split('::')
  if (halves.length > 2) return null
  const compressed = halves.length === 2
  const head = ipv6Side(halves[0]!, !compressed)
  const tail = compressed ? ipv6Side(halves[1]!, true) : []
  if (!head || !tail) return null
  const missing = 8 - head.length - tail.length
  if (compressed ? missing < 1 : missing !== 0) return null
  return [...head, ...Array.from({ length: missing }, () => '0'), ...tail].map(group => Number.parseInt(group, 16).toString(16))
}

/**
 * The client an address stands for, as a limit counts it: an IPv4 address as
 * it is, also written as an IPv6 one (`::ffff:192.0.2.1`), and the /64 of an
 * IPv6 address, which is what one connection is given. Anything else is kept
 * as it was written.
 *
 * @internal
 */
export function clientOf(address: string): string {
  const ip = address.trim().toLowerCase()
  const groups = ip.includes(':') ? ipv6Groups(ip) : null
  if (!groups) return ip
  if (groups.slice(0, 5).every(group => group === '0') && groups[5] === 'ffff') {
    return groups.slice(6).flatMap(group => [Number.parseInt(group, 16) >> 8, Number.parseInt(group, 16) & 255]).join('.')
  }
  return `${groups.slice(0, 4).join(':')}::/64`
}
