import { getRequestIP, type RequestEvent } from 'nuxt/server'
import { isIpAddress } from '../../convex/core/ip.js'

/** An address of this machine or a private network, IPv4 (mapped into IPv6 too) or IPv6: a proxy's, never a visitor's from the internet. */
const PRIVATE = /^(?:::ffff:)?(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)|^(?:::1$|f[cd][\da-f]{2}:|fe[89ab][\da-f]:)/i

/** An address without what some proxies and sockets write around it: a port (`203.0.113.9:443`, `[2001:db8::1]:443`), brackets, a zone (`fe80::1%en0`). */
const bare = (address: string): string => address.trim().replace(/^([\d.]+):\d+$/, '$1').replace(/^\[([^\]]*)\](?::\d+)?$/, '$1').replace(/%.*$/, '')

/** A forwarding header's entries, in the order the hops wrote them, each {@link bare}. */
const entriesOf = (header: string | null): string[] => (header ?? '').split(',').filter(entry => entry.trim()).map(bare)

const FORWARDED = 'x-forwarded-for'

/**
 * The hosts that give the server no address of the connection, by the Nitro
 * preset a build is for, and the header each writes the visitor's to itself,
 * over or after whatever the visitor sent. A Node server is without one only
 * on a Unix socket, which a proxy on the same machine alone connects to.
 */
const WRITTEN_BY_HOST: ReadonlyArray<readonly [preset: RegExp, header: string]> = [
  [/^cloudflare/, 'cf-connecting-ip'],
  [/^netlify/, 'x-nf-client-connection-ip'],
  [/^(?:vercel|deno-deploy|aws-lambda|node-)/, FORWARDED],
]

/** The header to read on a server that sees no connection; `undefined` where a visitor may have written any of them. */
function hostHeader(preset: string): string | undefined {
  if (import.meta.dev || process.env.VERCEL === '1') return FORWARDED
  return WRITTEN_BY_HOST.find(([host]) => host.test(preset))?.[1]
}

/** Said once per server: no visitor's address can be told here. */
let unknownWarned = false

function warnUnknown(preset: string): void {
  if (unknownWarned) return
  unknownWarned = true
  console.warn(`[nuxt-backend] This server (${preset || 'an unknown Nitro preset'}) is not told who connects to it, and any visitor can write ${FORWARDED}, so it reads no address and all visitors share one rate limit per address. Set PROTECTION_CLIENT_IP_HEADER to the header the proxy in front of it always writes the visitor's address to.`)
}

/**
 * The visitor's IP address, as far as nobody can forge it. Whoever
 * connects may send an `x-forwarded-for` of their own, which a proxy
 * usually adds to, so its first entries prove nothing:
 *
 * - a connection straight from the internet is the visitor's, whatever its
 *   headers say;
 * - one from a private address comes through a proxy, which wrote the last
 *   entry: read from the end, past the private hops;
 * - on a host that names no connection, the header that host itself writes
 *   (`WRITTEN_BY_HOST`) is read, and on any other (Nitro's `bun` and
 *   `deno-server` presets) none is: there is no address, and the deployment
 *   limits by the one it sees;
 * - with `PROTECTION_CLIENT_IP_HEADER`, the header the host writes the
 *   address to is the only one read, for a proxy with a public address of
 *   its own (a CDN), which reads as the visitor otherwise.
 *
 * `undefined` when what stands there is no IP address: the entry before it is
 * never read instead, as the visitor may have written that one.
 */
export function clientIp(event: RequestEvent, preset: string = import.meta.preset ?? ''): string | undefined {
  const found = addressOf(event, preset)
  return found && isIpAddress(found) ? found : undefined
}

/** What stands where {@link clientIp} reads the address. */
function addressOf(event: RequestEvent, preset: string): string | undefined {
  const named = process.env.PROTECTION_CLIENT_IP_HEADER
  if (named) return entriesOf(event.req.headers.get(named)).at(-1)
  const peer = bare(getRequestIP(event) ?? '')
  if (peer && !PRIVATE.test(peer)) return peer
  const header = peer ? FORWARDED : hostHeader(preset)
  if (!header) {
    warnUnknown(preset)
    return undefined
  }
  const hops = entriesOf(event.req.headers.get(header)).reverse()
  return hops.find(hop => !PRIVATE.test(hop)) ?? hops[0] ?? peer
}
