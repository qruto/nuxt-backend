/**
 * A composable's awaitable return, as an `async` test helper hands it back:
 * the same refs without its `then`. Returned as it is, `await` would adopt
 * it and wait for its server read, which a test's backend may never answer.
 */
export function kept<T extends object>(result: T): T {
  const { then: _then, ...fields } = Object.getOwnPropertyDescriptors(result) as PropertyDescriptorMap
  return Object.defineProperties({}, fields) as T
}
