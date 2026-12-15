import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveFunctionsDir } from '../../functions-dir'
import type { BillingProviderName } from '../../convex/billing/providers/types'
import type { GeneratedIds } from './generated'
import type { Environment } from './provider'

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

/**
 * Delete the 0.6 file once `billing.generated.ts` holds the provider's id
 * of each key it names, in every environment it names (the file's own, or
 * the one a sync made or moved to); else keep it, with the environments no
 * sync wrote yet (`pending`), and the keys a sync of theirs left without an
 * id (`stuck`: the catalog sells nothing under them).
 */
export function settleLeftover(leftover: LeftoverProducts, generated: GeneratedIds, provider: BillingProviderName): { deleted: true } | { deleted: false, pending: Environment[], stuck: string[] } {
  const pending: Environment[] = []
  const stuck: string[] = []
  for (const [environment, ids] of Object.entries(leftover.products) as Array<[Environment, Record<string, string> | undefined]>) {
    const entries = Object.entries(ids ?? {})
    const synced = generated[environment]?.[provider]?.products
    if (entries.length > 0 && !synced) pending.push(environment)
    else for (const [key, id] of entries) if (!synced?.[key]) stuck.push(`${environment} ${key} (${id})`)
  }
  if (pending.length > 0 || stuck.length > 0) return { deleted: false, pending, stuck }
  rmSync(leftover.path)
  return { deleted: true }
}
