import { describe, expect, it, vi } from 'vitest'
import { isPublicIp, PUBLIC_URL_MAX, publicUrlProblem, resolveProblem } from '../../src/convex/core/public-url'

// An address somebody else typed: what is refused before anything is asked,
// and what is refused once its host is looked up.

describe('publicUrlProblem', () => {
  it.each([
    'https://hooks.acme.com/panels',
    'https://acme.com',
    'https://ACME.com/hook?token=1#part',
    'https://hooks.acme.com:8443/in',
    'https://xn--80ak6aa92e.com/hook',
    'https://пример.рф/hook',
    'https://acme.com:443/hook',
  ])('lets a public https address through: %s', address => expect(publicUrlProblem(address)).toBeNull())

  it.each([
    ['not an address', 'malformed'],
    ['', 'malformed'],
    ['/hook', 'malformed'],
    [`https://acme.com/${'a'.repeat(PUBLIC_URL_MAX)}`, 'malformed'],
    ['http://acme.com/hook', 'not_https'],
    ['ftp://acme.com/hook', 'not_https'],
    ['file:///etc/passwd', 'not_https'],
    ['https://user@acme.com/hook', 'credentials'],
    ['https://user:secret@acme.com/hook', 'credentials'],
    ['https://acme.com:22/', 'port'],
    ['https://acme.com:80/', 'port'],
  ])('refuses %s: %s', (address, problem) => expect(publicUrlProblem(address)).toBe(problem))

  it.each([
    // An IP address in every notation a URL parser takes.
    'https://10.0.0.8/',
    'https://8.8.8.8/',
    'https://127.1/',
    'https://0x7f.0.0.1/',
    'https://0177.0.0.1/',
    'https://2130706433/',
    'https://1.1.1.1./',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:7f00:1]/',
    'https://[2606:4700:4700::1111]/',
    // Full-width digits read as an address too.
    'https://１２７.0.0.1/',
    // Names that only mean something nearby.
    'https://localhost/',
    'https://LOCALHOST/',
    'https://app.localhost/',
    'https://intranet/',
    'https://printer.local/',
    'https://metadata.google.internal/',
    'https://nas.lan/',
    'https://db.corp/',
    'https://1.0.0.127.in-addr.arpa/',
    'https://acme.example/',
    // A name that ends in a dot is the same name, and is not taken.
    'https://localhost./',
    'https://acme.com./',
    'https://under_score.acme.com/',
  ])('refuses a host that is no public name: %s', address => expect(publicUrlProblem(address)).toBe('private_host'))

  it('lets this machine through only when asked to', () => {
    for (const address of ['http://localhost:3000/hook', 'https://localhost/hook', 'http://127.0.0.1:4000/', 'http://[::1]:4000/', 'https://app.localhost/in']) {
      expect(publicUrlProblem(address)).not.toBeNull()
      expect(publicUrlProblem(address, { local: true })).toBeNull()
    }
    expect(publicUrlProblem('http://acme.com/', { local: true })).toBe('not_https')
    expect(publicUrlProblem('https://10.0.0.8/', { local: true })).toBe('private_host')
    expect(publicUrlProblem('ftp://localhost/', { local: true })).toBe('not_https')
    expect(publicUrlProblem('http://user@localhost/', { local: true })).toBe('credentials')
  })
})

describe('isPublicIp', () => {
  it.each(['8.8.8.8', '1.1.1.1', '100.63.255.255', '100.128.0.0', '172.15.0.1', '172.32.0.1', '192.0.1.1', '223.255.255.255', '2606:4700:4700::1111', '2a00:1450:4001:82a::200e', '2001:4860:4860::8888'])('%s is public', ip => expect(isPublicIp(ip)).toBe(true))

  it.each([
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '100.127.255.255', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.8', '192.0.2.1',
    '192.88.99.1', '192.168.1.1', '198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.7', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:8.8.8.8', '::ffff:10.0.0.1', '64:ff9b::a00:1', '100::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fec0::1', 'ff02::1',
    '2001::1', '2001:db8::1', '2002:7f00:1::', '3fff::1', '4000::1',
    '', 'acme.com', '8.8.8', '08.8.8.8', '8.8.8.8:80', '[2606:4700::1111]',
  ])('%s is not', ip => expect(isPublicIp(ip)).toBe(false))
})

/** A resolver's JSON answer. */
const dns = (records: Array<[type: number, data: string]>, status = 0) => Response.json({ Status: status, Answer: records.map(([type, data]) => ({ type, data })) })

/** Answers each lookup by its resolver and record type. */
function resolver(answers: (host: string, type: string) => Response | Promise<Response>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    return answers(url.hostname, url.searchParams.get('type')!)
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>
}

describe('resolveProblem', () => {
  it('lets a host through when every address of it is public', async () => {
    const fetcher = resolver((_, type) => type === 'A' ? dns([[5, 'edge.acme.com.'], [1, '8.8.8.8']]) : dns([[28, '2606:4700::1111']]))
    expect(await resolveProblem('acme.com', fetcher)).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('refuses a host with one private address among public ones', async () => {
    expect(await resolveProblem('acme.com', resolver((_, type) => type === 'A' ? dns([[1, '8.8.8.8'], [1, '169.254.169.254']]) : dns([])))).toBe('private_address')
    expect(await resolveProblem('acme.com', resolver((_, type) => type === 'A' ? dns([[1, '8.8.8.8']]) : dns([[28, '::1']])))).toBe('private_address')
  })

  it('says when the name has no address', async () => {
    expect(await resolveProblem('gone.acme.com', resolver(() => dns([], 3)))).toBe('unresolved')
    expect(await resolveProblem('mail.acme.com', resolver(() => dns([])))).toBe('unresolved')
  })

  it('asks the second resolver when the first does not answer, and refuses without any answer', async () => {
    const second = resolver((host, type) => {
      if (host === 'cloudflare-dns.com') return new Response('busy', { status: 503 })
      return type === 'A' ? dns([[1, '8.8.8.8']]) : dns([])
    })
    expect(await resolveProblem('acme.com', second)).toBeNull()
    expect(await resolveProblem('acme.com', resolver(() => dns([], 2)))).toBe('lookup_failed')
    expect(await resolveProblem('acme.com', resolver(() => Promise.reject(new Error('offline'))))).toBe('lookup_failed')
    expect(await resolveProblem('acme.com', resolver(() => new Response('<html>')))).toBe('lookup_failed')
  })
})
