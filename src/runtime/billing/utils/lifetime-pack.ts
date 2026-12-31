import type { Pack } from '../../../convex/billing/types/records.js'

/** What says how a pack is sold: what its buyer owns for good. */
export type SoldPack = Pick<Pack, 'plan' | 'featureKeys'>

/** Whether a pack sells a feature or a plan its buyer owns for good, and buys once, rather than credits to use up. A backend not deployed yet beside this page answers no keys, and sells credits alone. */
export const isLifetimePack = ({ plan, featureKeys }: SoldPack): boolean => plan !== undefined || Boolean((featureKeys as string[] | undefined)?.length)
