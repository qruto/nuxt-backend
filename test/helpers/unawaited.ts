/**
 * A composable's return without its `then`, for an `async` test helper that
 * hands one back. `usePricing()`, `useAccessPhase()` and
 * `useReferralInvite()` can be awaited until their server read settles, so
 * an `async` function that returns one as it is waits for that read too,
 * and a read the mock has no answer for never settles.
 */
export function unawaited<T extends object>(result: T): T {
  const { then: _then, ...fields } = Object.getOwnPropertyDescriptors(result) as PropertyDescriptorMap
  return Object.defineProperties({}, fields) as T
}
