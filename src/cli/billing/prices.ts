import type { ProductPriceWrite, ProviderProduct } from '../../convex/billing/providers/provider'
import type { PolarProvider } from '../../convex/billing/providers/polar/index'
import { missingCurrencyPrices } from './objects'
import type { SyncLogEntry } from './provider'

// The presentment prices a product that exists already gains in `billing
// sync` when the catalog prices another currency.

/**
 * Add the presentment prices a product that exists lacks: the catalog
 * prices a currency the product has no price in yet. The prices it has
 * stay, so no order or subscription on them changes; an amount that differs
 * in a currency both have is drift, reported where the product is found.
 * The listed product takes its new prices, so what reads it later in the
 * run sees them.
 */
export async function addCurrencyPrices(
  provider: Pick<PolarProvider, 'catalog'>,
  product: ProviderProduct | undefined,
  wanted: ProductPriceWrite[],
  key: string,
  { dryRun, log }: { dryRun: boolean, log: SyncLogEntry[] },
): Promise<void> {
  if (!product) return
  const missing = missingCurrencyPrices(product, wanted)
  if (missing.length === 0) return
  const note = `adds its price in ${missing.map(price => price.currency).join(', ')}`
  if (dryRun) {
    log.push({ action: 'would-update', kind: 'product', key, id: product.id, note })
    return
  }
  product.prices = (await provider.catalog.update(product.id, { addPrices: missing })).prices
  log.push({ action: 'updated', kind: 'product', key, id: product.id, note })
}
