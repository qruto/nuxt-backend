/**
 * The error of a call whose function the provided `api` lacks, and the dev
 * warning of a composable that reads one. The app's generated `api` holds
 * every packaged function once `backend/backend.ts` deploys them, so it is
 * missing before the first codegen, while its domain's key is out of
 * `defineBackend`, or from an `{ api }` of the caller's own.
 *
 * @internal
 * @param name - The function: `setFlag`.
 * @param caller - What needs it, as a subject: `The Flags tab`, `useShareLink()`.
 * @param key - The key of `defineBackend` the function exists under, when it is not in every app: `admin.reports`.
 */
export function missingFunction(name: string, caller: string, key?: string): Error {
  return new Error(`[nuxt-backend] ${caller} needs \`${name}\`, which backend/backend.ts deploys with \`export * from 'nuxt-backend/api'\`${key ? ` and the \`${key}\` key of defineBackend` : ''}. Run \`npx nuxt-backend dev\` once it does, or pass an \`{ api }\` that holds it.`)
}

/**
 * How a composable's actions take the function they call: the function, or
 * the error of {@link missingFunction} when the provided `api` lacks it.
 *
 * @internal
 */
export function deployed(caller: string, key?: string) {
  return <T>(call: T | undefined, name: string): T => {
    if (!call) throw missingFunction(name, caller, key)
    return call
  }
}
