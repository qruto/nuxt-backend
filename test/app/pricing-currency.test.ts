import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { clearNuxtData, useState } from '#app'
import type { Pricing } from '#hub/billing-records'
import { mockBackend } from 'nuxt-backend/test-utils'
import { registerComponents } from '../helpers/register-components'
import { usePricing, type UsePricingReturn } from '../../src/runtime/billing/composables/use-pricing'

await registerComponents('PricingTable')
const { default: PricingTable } = await import('../../src/runtime/billing/components/PricingTable.vue')

// The currency usePricing reads the pricing in, over the backend mock: the
// visitor's guess (this browser's language), a `?currency=` in the address,
// the visitor's own pick, and the page's option, in that order of strength;
// the server's answer names the one it priced in.

enableAutoUnmount(afterEach)

const asked: Array<string | undefined> = []

beforeEach(() => {
  clearNuxtData()
  asked.length = 0
  useState('backend:pricing:currency').value = null
  mockBackend({
    queries: {
      // As getPricing answers: in the currency asked for when the catalog prices it, else its own.
      'backend:getPricing': (args: { currency?: string }): Pricing => {
        // useBilling's own catalog read, which names a subscription's
        // product, asks in no currency: only usePricing's reads are counted.
        if (args.currency !== undefined) asked.push(args.currency)
        return { plans: [], packs: [], currency: args.currency === 'eur' ? 'eur' : 'usd', currencies: ['usd', 'eur'] }
      },
    },
  })
})

/** Mount a component reading the pricing, at `route`, and hand back what usePricing returned. */
async function read(route = '/pricing', options: Parameters<typeof usePricing>[0] = {}): Promise<UsePricingReturn> {
  let pricing!: UsePricingReturn
  await mountSuspended(defineComponent({
    setup() {
      pricing = usePricing(options)
      return () => h('p', pricing.currency.value)
    },
  }), { route })
  await flushPromises()
  return pricing
}

describe('usePricing\'s currency', () => {
  it('starts from the visitor\'s, and lists what the catalog prices', async () => {
    const pricing = await read()
    // This browser asks for en-US.
    expect(asked.at(-1)).toBe('usd')
    expect(pricing.currency.value).toBe('usd')
    expect(pricing.currencies.value).toEqual(['usd', 'eur'])
  })

  it('follows a ?currency= in the address, then the visitor\'s pick over it, and the page\'s option over both', async () => {
    const linked = await read('/pricing?currency=EUR')
    expect(linked.currency.value).toBe('eur')
    linked.setCurrency('usd')
    await flushPromises()
    expect(linked.currency.value).toBe('usd')
    // Not a code: ignored.
    linked.setCurrency('dollars')
    await flushPromises()
    expect(linked.currency.value).toBe('usd')
    const fixed = await read('/pricing?currency=usd', { currency: 'eur' })
    expect(fixed.currency.value).toBe('eur')
  })
})

describe('<PricingTable>\'s currency switch', () => {
  it('stays on the page, with the focus in it, while the other currency\'s prices load', async () => {
    const backend = mockBackend()
    const pricing = (currency: string): Pricing => ({ plans: [], packs: [], currency, currencies: ['usd', 'eur'] })
    backend.state.queries['backend:getPricing'] = ({ currency = 'usd' }: { currency?: string }) => (currency === 'usd' ? pricing('usd') : undefined)
    const table = await mountSuspended(PricingTable, { attachTo: document.body, route: '/pricing' })
    await flushPromises()
    const select = table.get<HTMLSelectElement>('[data-pricing="currency-select"]')
    select.element.focus()
    await select.setValue('eur')
    await flushPromises()
    expect(table.attributes('data-loading')).toBe('')
    expect(document.activeElement).toBe(select.element)

    backend.state.queries['backend:getPricing'] = ({ currency = 'usd' }: { currency?: string }) => pricing(currency)
    await flushPromises()
    expect(table.attributes('data-loading')).toBeUndefined()
    expect(document.activeElement).toBe(select.element)
    expect(select.element.value).toBe('eur')
  })
})
