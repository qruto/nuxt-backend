/** A contact as a link: an address as `mailto:`, a URL as itself, anything else none. */
export function contactHref(contact: string): string | null {
  if (!/[\s/:]/.test(contact) && contact.indexOf('@') > 0 && contact.lastIndexOf('.') > contact.indexOf('@')) return `mailto:${contact}`
  return /^https?:\/\//i.test(contact) ? contact : null
}
