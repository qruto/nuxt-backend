import type { Polar } from '@polar-sh/sdk'
import { productsUpdate } from '@polar-sh/sdk/funcs/productsUpdate.js'
import { missingCurrencyPrices } from './objects'
import type { SyncLogEntry } from './provider'

// The presentment prices a product that exists already gains in `billing
// sync` when the catalog prices another currency.

/** A product as the provider lists it, with the fields the price alignment reads. */
interface ListedProduct { id: string, prices?: unknown[] }

/**
 * Add the presentment prices a product that exists lacks: the catalog
 * prices a currency the product has no price in yet. Its prices are kept by
 * id, so no order or subscription on them changes; an amount that differs
 * in a currency both have is drift, reported where the product is found.
 * The listed product takes its new prices, so what reads it later in the
 * run sees them.
 */
export async function addCurrencyPrices<Price extends { amountType: string }>(
  client: Polar,
  product: ListedProduct | undefined,
  wanted: Price[],
  key: string,
  { dryRun, log }: { dryRun: boolean, log: SyncLogEntry[] },
): Promise<void> {
  if (!product) return
  const missing = missingCurrencyPrices(product, wanted)
  if (missing.length === 0) return
  const note = `adds its price in ${missing.map(price => (price as { priceCurrency?: string }).priceCurrency).join(', ')}`
  if (dryRun) {
    log.push({ action: 'would-update', kind: 'product', key, id: product.id, note })
    return
  }
  const kept = ((product.prices ?? []) as Array<{ id?: string, isArchived?: boolean }>).filter(price => price.id && !price.isArchived).map(price => ({ id: price.id! }))
  const updated = await productsUpdate(client, { id: product.id, productUpdate: { prices: [...kept, ...missing] as never } })
  if (!updated.ok) throw updated.error
  product.prices = updated.value.prices
  log.push({ action: 'updated', kind: 'product', key, id: product.id, note })
}
