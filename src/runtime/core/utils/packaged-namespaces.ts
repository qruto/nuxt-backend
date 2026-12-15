// The namespaces the composables read (`useBilling()` reads `api.billing`) and
// the one module an app deploys their functions from. The Nuxt module maps the
// generated `api` by it (src/nuxt/registry/data.ts), and the test mock names
// its functions by it (src/runtime/test-utils/install.ts). It imports nothing:
// both a build in Node and the browser load it.

/** The module every packaged function is deployed under: `backend:<name>`. */
export const BACKEND_MODULE = 'backend'

/**
 * The packaged namespaces, each a module of its own until 0.7, all one
 * module since: whether an app serves it without asking (`true`), or the key
 * of `defineBackend` that turns it on. Any other name is a file of the app's
 * own (`jobs`, or one it adds) and keeps its module.
 */
export const PACKAGED_NAMESPACES: Readonly<Record<string, true | string>> = {
  auth: true, account: true, admin: true, email: true, audit: true, notifications: true, flags: true,
  webhooks: true, access: true, waitlist: true, storage: true, billing: 'billing', referrals: 'referrals', ai: 'ai', presence: 'presence',
}
