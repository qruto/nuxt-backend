/**
 * Whether the development-only diagnostics run: `import.meta.dev`, read
 * once. A flag on an object so the tests can turn them on. With them on, a
 * composable warns about a setup mistake, an unexpected failure is logged
 * with its original error, and its `message` keeps the auth client's text
 * or the package's setup message (see `failureOf`).
 */
export const diagnostics = { enabled: Boolean(import.meta.dev) }

const logged = new WeakSet<object>()

/**
 * Log the original error of an unexpected failure, in development and once
 * per error: its `message` is worded for a person, so the cause is the
 * console's to show. `prefix` says what failed: `[nuxt-backend] query failed:`.
 */
export function logOriginal(prefix: string, original: unknown): void {
  if (!diagnostics.enabled || original === null || original === undefined) return
  if (typeof original === 'object') {
    if (logged.has(original)) return
    logged.add(original)
  }
  console.error(prefix, original)
}
