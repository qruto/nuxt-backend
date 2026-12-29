// Whether an email address is one the provider can send to: the one check
// the forms, the domains and the component's send all make. Pure, so the
// browser, the Convex runtime and the CLI share it.

/** The longest an address can be (RFC 5321). */
export const EMAIL_ADDRESS_MAX = 254

/** A bare address in ASCII: a dotted local part of at most 64 characters, then a domain of two labels or more. */
const ADDRESS = /^(?=[^@]{1,64}@)[\w!#$%&'*+/=?^`{|}~-]+(?:\.[\w!#$%&'*+/=?^`{|}~-]+)*@(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+(?:[a-z]{2,63}|xn--[a-z\d-]{0,58}[a-z\d])$/i

/** The domains no mail goes to: those kept for documentation and tests (RFC 2606, RFC 6761), and `test.com`, which the provider refuses with them. */
const RESERVED_DOMAIN = /@(?:(?:.+\.)?(?:example\.(?:com|net|org)|example|test|invalid|localhost)|test\.com)$/i

/**
 * Why no email can go to `address`, a bare one, or `null` when one can:
 * `malformed` for anything that is not an address (a display name, a list,
 * a second `@`), `reserved` for a domain kept for examples and tests, which
 * the provider refuses. One address it refuses makes it refuse the whole
 * request the address is in.
 *
 * @example
 * ```ts
 * addressProblem('ana@acme.com') // null
 * addressProblem('ana <ana@acme.com>') // 'malformed'
 * addressProblem('ana@example.com') // 'reserved'
 * ```
 */
export function addressProblem(address: string): 'malformed' | 'reserved' | null {
  if (address.length > EMAIL_ADDRESS_MAX || !ADDRESS.test(address)) return 'malformed'
  return RESERVED_DOMAIN.test(address) ? 'reserved' : null
}

/**
 * The team's addresses an option names, one or several, each once. Checked
 * as the backend is defined: a typo must not wait for the first email.
 * `option` is what the error calls it.
 */
export function teamAddresses(value: string | readonly string[] | undefined, option: string): string[] {
  const addresses = (typeof value === 'string' ? [value] : [...value ?? []]).map(address => String(address).trim().toLowerCase())
  // A reserved domain is refused when the email goes out: it must not keep the backend from being defined.
  const wrong = addresses.find(address => ![null, 'reserved'].includes(addressProblem(address)))
  if (wrong !== undefined) throw new TypeError(`[nuxt-backend] ${option} holds ${JSON.stringify(wrong)}, which is not an email address.`)
  return [...new Set(addresses)]
}
