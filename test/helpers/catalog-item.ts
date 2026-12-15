/**
 * The `createCheckout` arguments for a catalog key: a pack's key as
 * `{ pack }`, a plan's as `{ plan }`, and a plan's other price as
 * `<plan>:<interval>`, `{ plan, interval }`. Packs here are the keys the
 * test catalogs name packs with (`credits…`, `pack…`).
 */
export function catalogItem(key: string): { plan: string, interval?: 'month' | 'year' } | { pack: string } {
  if (/^(?:credits|pack)/.test(key)) return { pack: key }
  const [plan, interval] = key.split(':') as [string, ('month' | 'year')?]
  return interval ? { plan, interval } : { plan }
}
