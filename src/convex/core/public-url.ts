import { ipv6Groups, isIpAddress } from './ip.js'
import { isLoopbackUrl } from './loopback.js'

// Whether an address somebody else typed may be fetched from this backend.
// An unchecked one would let them reach what only the backend can
// (server-side request forgery): the machine it runs on, a private network,
// a cloud's metadata service.
//
// Four rules, each of which holds without the others. The first two are
// here, the last two are the caller's:
//
// 1. The address is `https`, and names a public host, never a bare IP
//    address (`publicUrlProblem`): checked when it is saved and again
//    before every request.
// 2. Every address the host resolves to is a public one (`resolveProblem`):
//    checked before every request, since DNS can change after the save.
// 3. A redirect is never followed (`redirect: 'manual'`): it would skip
//    both checks.
// 4. The answer is not shown to whoever typed the address, and what is read
//    of it is capped: a request that did reach something would tell nobody
//    what is there.
//
// What stays: Convex's runtime resolves the host again as it connects, and
// offers no way to pin the address that was checked, so DNS that answers
// differently a moment later passes rule 2. Rule 1 covers it: the server
// that answers must hold a certificate for the host's own name, which
// nothing inside a private network does, and the request is sent only after
// that. A self-hosted deployment on a private network puts an egress proxy
// in front as well.

/** The longest address kept. */
export const PUBLIC_URL_MAX = 2048

/** Why an address can't be saved or fetched, before anything is resolved. */
export type PublicUrlProblem
  /** It does not read as a URL, or is too long. */
  = | 'malformed'
  /** It is not `https`. */
    | 'not_https'
  /** It holds a user name or a password: they would land in logs. */
    | 'credentials'
  /** Its port is a system one other than 443. */
    | 'port'
  /** Its host is an IP address, a name with no dot, or a name kept for private networks. */
    | 'private_host'

/** Why a host that reads well can't be reached now. */
export type ResolveProblem
  /** One of its addresses is not a public one. */
  = | 'private_address'
  /** No address answers to the name. */
    | 'unresolved'
  /** The name could not be looked up: try again later. */
    | 'lookup_failed'

/**
 * A public host name: labels of letters, digits and inner hyphens, two or
 * more, the last one starting with a letter. An IPv4 address in any of the
 * spellings a URL parser takes (`127.1`, `0x7f.1`, `2130706433`) ends in a
 * number, and an IPv6 one is in brackets, so neither is a name.
 */
const HOST_NAME = /^(?=.{4,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z][a-z\d-]{0,61}[a-z\d]$/

/** The names that only mean something on one machine or one network: RFC 6761, RFC 6762, RFC 7686, RFC 8375, RFC 9476, ICANN's `.internal`, and the habits of home and office networks. */
const PRIVATE_SUFFIXES = ['localhost', 'local', 'internal', 'intranet', 'private', 'corp', 'home', 'lan', 'arpa', 'test', 'example', 'invalid', 'onion', 'alt']

/**
 * Why `address` can't be fetched, or `null` when it reads as a public
 * `https` address. `local` lets in `http` and `https` on this machine too:
 * for a backend that itself runs on the developer's machine, so an app is
 * tried with a receiver beside it.
 *
 * @example
 * ```ts
 * publicUrlProblem('https://hooks.acme.com/panels') // null
 * publicUrlProblem('https://10.0.0.8/') // 'private_host'
 * ```
 */
export function publicUrlProblem(address: string, { local = false }: { local?: boolean } = {}): PublicUrlProblem | null {
  if (address.length > PUBLIC_URL_MAX) return 'malformed'
  let url: URL
  try {
    url = new URL(address)
  }
  catch {
    return 'malformed'
  }
  if (url.username || url.password) return 'credentials'
  if (local && isLoopbackUrl(address) && (url.protocol === 'http:' || url.protocol === 'https:')) return null
  if (url.protocol !== 'https:') return 'not_https'
  if (url.port && Number(url.port) < 1024) return 'port'
  const host = url.hostname.toLowerCase()
  if (!HOST_NAME.test(host)) return 'private_host'
  return PRIVATE_SUFFIXES.includes(host.slice(host.lastIndexOf('.') + 1)) ? 'private_host' : null
}

/** The IPv4 blocks that are not public: IANA's special-purpose registry, multicast and the reserved top. As the block's first address and its length. */
const PRIVATE_V4: ReadonlyArray<readonly [address: number, bits: number]> = [
  [v4(0, 0, 0, 0), 8],
  [v4(10, 0, 0, 0), 8],
  [v4(100, 64, 0, 0), 10],
  [v4(127, 0, 0, 0), 8],
  [v4(169, 254, 0, 0), 16],
  [v4(172, 16, 0, 0), 12],
  [v4(192, 0, 0, 0), 24],
  [v4(192, 0, 2, 0), 24],
  [v4(192, 88, 99, 0), 24],
  [v4(192, 168, 0, 0), 16],
  [v4(198, 18, 0, 0), 15],
  [v4(198, 51, 100, 0), 24],
  [v4(203, 0, 113, 0), 24],
  [v4(224, 0, 0, 0), 3],
]

/** Four octets as one unsigned number. */
function v4(a: number, b: number, c: number, d: number): number {
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0
}

/**
 * Whether an IP address is one anybody on the internet can reach. An IPv4
 * address outside the reserved blocks; an IPv6 one in `2000::/3`, the only
 * block handed out, less the parts of it that carry an IPv4 address (6to4,
 * Teredo) or are kept for protocols and documentation. Everything else is
 * refused, an IPv4 address written as IPv6 included: a host has an `A`
 * record for that. Fails closed on anything that is no IP address.
 */
export function isPublicIp(ip: string): boolean {
  if (!isIpAddress(ip)) return false
  if (!ip.includes(':')) {
    const [a, b, c, d] = ip.split('.').map(Number) as [number, number, number, number]
    const address = v4(a, b, c, d)
    return !PRIVATE_V4.some(([block, bits]) => (address ^ block) >>> (32 - bits) === 0)
  }
  const groups = ipv6Groups(ip)
  if (!groups) return false
  const [first, second] = groups.map(group => Number.parseInt(group, 16)) as [number, number]
  if (first >> 13 !== 1) return false
  // 2001::/23 (Teredo and other protocols), 2001:db8::/32, 2002::/16 (6to4), 3fff::/20 (documentation).
  if (first === 0x2001 && (second < 0x200 || second === 0xDB8)) return false
  return first !== 0x2002 && !(first === 0x3FFF && second < 0x1000)
}

/** The two public resolvers that answer DNS over HTTPS as JSON, the second for when the first does not. */
const RESOLVERS = ['https://cloudflare-dns.com/dns-query', 'https://dns.google/resolve'] as const

/** How long one lookup may take. */
const LOOKUP_TIMEOUT_MS = 5_000

/** The DNS record types that hold an address, by their numbers in an answer. */
const ADDRESS_TYPES = { A: 1, AAAA: 28 } as const

/** The addresses of one type a host has, or `null` when the resolver gave no usable answer. */
async function lookup(resolver: string, host: string, type: keyof typeof ADDRESS_TYPES, fetcher: typeof fetch): Promise<string[] | null> {
  try {
    const response = await fetcher(`${resolver}?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { accept: 'application/dns-json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    })
    if (!response.ok) return null
    const { Status: status, Answer: answer = [] } = await response.json() as { Status?: number, Answer?: Array<{ type?: number, data?: string }> }
    // 0 is an answer, 3 says the name does not exist. Anything else is the resolver's trouble.
    if (status === 3) return []
    if (status !== 0) return null
    // A chain of aliases is in the answer too: only the addresses at its end count.
    return answer.filter(record => record.type === ADDRESS_TYPES[type]).map(record => String(record.data))
  }
  catch {
    return null
  }
}

/**
 * Why nothing can be fetched from `host` now, or `null` when every address it
 * resolves to is public. One that is not refuses the host, whatever the
 * others are: the connection may take any of them. Looked up over HTTPS, as
 * Convex's runtime has no DNS of its own; the second resolver is asked when
 * the first does not answer. No answer at all refuses it for now.
 */
export async function resolveProblem(host: string, fetcher: typeof fetch = fetch): Promise<ResolveProblem | null> {
  for (const resolver of RESOLVERS) {
    const [v4s, v6s] = await Promise.all([lookup(resolver, host, 'A', fetcher), lookup(resolver, host, 'AAAA', fetcher)])
    if (!v4s || !v6s) continue
    const addresses = [...v4s, ...v6s]
    if (addresses.length === 0) return 'unresolved'
    return addresses.every(isPublicIp) ? null : 'private_address'
  }
  return 'lookup_failed'
}
