import { vi } from 'vitest'
import { fromWire, toWire } from './polar-fake/client'

// Polar's catalog API as one mock a call, for a suite that says what each
// answers and reads what it was sent, both in camelCase. The package's own
// adapter makes the requests (`polarWire().fetch`), so a suite checks what
// goes over the wire, not which function made it.

/** What a mocked call answers: an object of the API, or the refusal of one. */
export type WireAnswer = { ok: boolean, value?: unknown, error?: unknown }
type Json = Record<string, unknown>
type Call = (request: Json) => Promise<WireAnswer>

const call = () => vi.fn<Call>()

/**
 * One mock per call of Polar's catalog API. A create or an update answers
 * what it was sent, under the mock's own fields. What a listed object
 * leaves out is filled as Polar always sends it: a product's name (`names`,
 * by catalog key), a price's currency, a benefit's type, the organization's
 * id and slug.
 */
export function polarWire(names: Readonly<Record<string, string>> = {}) {
  const calls = {
    metersList: call(), metersCreate: call(),
    benefitsList: call(), benefitsCreate: call(), benefitsUpdate: call(),
    checkoutLinksList: call(),
    customFieldsList: call(), customFieldsCreate: call(),
    organizationsListOrganizations: call(),
    productsList: call(), productsCreate: call(), productsUpdate: call(), productsUpdateBenefits: call(),
  }
  const lists: Record<string, ReturnType<typeof call>> = {
    'meters': calls.metersList, 'benefits': calls.benefitsList, 'checkout-links': calls.checkoutLinksList,
    'custom-fields': calls.customFieldsList, 'organizations': calls.organizationsListOrganizations, 'products': calls.productsList,
  }
  const creates: Record<string, ReturnType<typeof call>> = {
    'meters': calls.metersCreate, 'benefits': calls.benefitsCreate, 'custom-fields': calls.customFieldsCreate, 'products': calls.productsCreate,
  }
  /** The answer as the provider would send it: what was asked, the mock's fields over it. */
  const respond = (answer: WireAnswer, asked: Json = {}): Response => {
    if (!answer.ok) {
      const { statusCode = 422, message } = (answer.error ?? {}) as { statusCode?: number, message?: string }
      return Response.json({ error: 'refused', detail: message }, { status: statusCode })
    }
    return Response.json({ ...asked, ...toWire(answer.value ?? {}) as Json })
  }
  const complete: Record<string, (item: Json) => Json> = {
    products: item => ({
      name: names[String((item.metadata as Json | undefined)?.key)] ?? item.id,
      ...item,
      ...(Array.isArray(item.prices) ? { prices: (item.prices as Json[]).map(price => ({ price_currency: 'usd', ...price })) } : {}),
    }),
    benefits: item => ({ type: 'feature_flag', ...item }),
    organizations: item => ({ id: 'org_1', slug: 'acme', ...item }),
  }
  const itemsOf = (kind: string, answer: WireAnswer): Json[] => (answer.value as { result: { items: Json[] } }).result.items.map((item) => {
    const sent = toWire(item) as Json
    return complete[kind]?.(sent) ?? sent
  })
  const held = async (kind: string, id: string | undefined) => itemsOf(kind, await lists[kind]!({})).find(item => item.id === id)
  const fetch = (async (input, init) => {
    const { pathname } = new URL(String(input instanceof Request ? input.url : input))
    const [kind = '', id, sub] = pathname.replace(/^\/v1\//, '').split('/').filter(Boolean)
    const body = init?.body ? JSON.parse(String(init.body)) as Json : undefined
    const sent = fromWire(body ?? {}) as Json
    if (init?.method === 'GET' && id) return Response.json(await held(kind, id) ?? {})
    if (init?.method === 'GET') {
      const answer = await lists[kind]!({})
      return answer.ok ? Response.json({ items: itemsOf(kind, answer), pagination: { max_page: 1 } }) : respond(answer)
    }
    if (sub === 'benefits') return respond(await calls.productsUpdateBenefits({ id, productBenefitsUpdate: sent }))
    if (init?.method === 'POST') return respond(await creates[kind]!(sent), body)
    const before = { ...await held(kind, id), ...body }
    if (kind === 'products') return respond(await calls.productsUpdate({ id, productUpdate: sent }), before)
    return respond(await calls.benefitsUpdate({ id, requestBody: sent }), before)
  }) as typeof globalThis.fetch
  return { ...calls, fetch }
}
