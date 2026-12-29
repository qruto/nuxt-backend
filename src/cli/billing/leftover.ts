import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveFunctionsDir } from '../../functions-dir'
import type { BillingProviderName } from '../../convex/billing/providers/types'
import type { GeneratedIds } from './generated'
import type { Environment, ProviderIds } from './provider'

// 0.6 sold on Stripe, Dodo and Creem by provider ids kept by hand, by
// environment, inline in `setupBilling`; the Upgrade page has the app move
// them to `backend/billing.products.ts`.
// `billing sync` reads it as what to adopt, so the products 0.6 sold (and
// every subscriber on them) carry over, and deletes it once each of its ids
// is in `billing.generated.ts`.

/** The ids a 0.6 app kept by hand, by environment and catalog key, and where. */
export interface LeftoverProducts {
  path: string
  products: Partial<Record<Environment, Record<string, string>>>
}

/** `backend/billing.products.ts`, or `null` when there is none. A file that does not import throws, naming it. */
export async function loadLeftoverProducts(rootDir: string): Promise<LeftoverProducts | null> {
  const path = join(rootDir, resolveFunctionsDir(rootDir), 'billing.products.ts')
  if (!existsSync(path)) return null
  try {
    const module = await import(`${pathToFileURL(path).href}?t=${Date.now()}`) as { products?: LeftoverProducts['products'] }
    return { path, products: module.products ?? {} }
  }
  catch (error) {
    throw new Error(`${path} does not load (${error instanceof Error ? error.message.split('\n')[0] : String(error)}): billing sync adopts the products 0.6 sold from it. Fix it, or adopt them with --adopt key=id.`, { cause: error })
  }
}

/** The keys whose 0.6 id the synced map does not hold, as a product it sells or one another product replaced. */
function notTaken(ids: Record<string, string>, synced: ProviderIds): string[] {
  const held = new Set([...Object.values(synced.products), ...Object.keys(synced.superseded ?? {})])
  return Object.entries(ids).filter(([, id]) => !held.has(id)).map(([key, id]) => `${key} (${id})`)
}

/**
 * Delete the 0.6 file once `billing.generated.ts` holds the provider's id
 * of each key it names, in every environment it names (the file's own, or
 * the one a sync made or moved to); else keep it, with the environments no
 * sync wrote yet (`pending`), and the ids a sync of theirs did not take over
 * (`stuck`: the catalog sells nothing under the key, or another product
 * holds it).
 */
export function settleLeftover(leftover: LeftoverProducts, generated: GeneratedIds, provider: BillingProviderName): { deleted: true } | { deleted: false, pending: Environment[], stuck: string[] } {
  const pending: Environment[] = []
  const stuck: string[] = []
  for (const [environment, ids] of Object.entries(leftover.products) as Array<[Environment, Record<string, string> | undefined]>) {
    if (!ids || !Object.keys(ids).length) continue
    const synced = generated[environment]?.[provider]
    if (synced?.products) stuck.push(...notTaken(ids, synced).map(entry => `${environment} ${entry}`))
    else pending.push(environment)
  }
  if (pending.length > 0 || stuck.length > 0) return { deleted: false, pending, stuck }
  rmSync(leftover.path)
  return { deleted: true }
}
