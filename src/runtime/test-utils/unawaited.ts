/**
 * A composable's return without its `then`, for an `async` test helper that
 * hands one back. `usePricing()`, `useAccessPhase()` and
 * `useReferralInvite()` can be awaited until their server read settles, so
 * an `async` function that returns one as it is waits for that read too,
 * and a read the mock has no answer for never settles. The same refs,
 * minus the wait.
 *
 * @example
 * ```ts
 * import { unawaited } from 'nuxt-backend/test-utils'
 *
 * async function readPricing(): Promise<UsePricingReturn> {
 *   let pricing!: UsePricingReturn
 *   await mountSuspended(defineComponent({ setup: () => { pricing = usePricing(); return () => null } }))
 *   return unawaited(pricing)
 * }
 * ```
 */
export function unawaited<T extends object>(result: T): T {
  const { then: _then, ...fields } = Object.getOwnPropertyDescriptors(result) as PropertyDescriptorMap
  return Object.defineProperties({}, fields) as T
}
