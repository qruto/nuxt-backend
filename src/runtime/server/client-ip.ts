import { getRequestIP, type RequestEvent } from 'nuxt/server'

/** An address of this machine or a private network, IPv4 (mapped into IPv6 too) or IPv6: a proxy's, never a visitor's from the internet. */
const PRIVATE = /^(?:::ffff:)?(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)|^(?:::1$|f[cd][\da-f]{2}:|fe[89ab][\da-f]:)/i

/** A forwarding header's entries, in the order the hops wrote them, each without the port some proxies add to an IPv4 address. */
const entriesOf = (header: string | null): string[] => (header ?? '').split(',').map(entry => entry.trim().replace(/^([\d.]+):\d+$/, '$1')).filter(Boolean)

/**
 * The visitor's IP address, as far as nobody can forge it. Whoever
 * connects may send an `x-forwarded-for` of their own, which a proxy
 * usually adds to, so its first entries prove nothing:
 *
 * - a connection straight from the internet is the visitor's, whatever its
 *   headers say;
 * - one from a private address comes through a proxy, which wrote the last
 *   entry: read from the end, past the private hops;
 * - with `PROTECTION_CLIENT_IP_HEADER`, the header the host writes the
 *   address to is the only one read, for a proxy with a public address of
 *   its own (a CDN), which reads as the visitor otherwise.
 */
export function clientIp(event: RequestEvent): string | undefined {
  const named = process.env.PROTECTION_CLIENT_IP_HEADER
  if (named) return entriesOf(event.req.headers.get(named)).at(-1)
  const peer = getRequestIP(event)
  if (peer && !PRIVATE.test(peer)) return peer
  const hops = entriesOf(event.req.headers.get('x-forwarded-for')).reverse()
  return hops.find(hop => !PRIVATE.test(hop)) ?? hops[0] ?? peer
}
