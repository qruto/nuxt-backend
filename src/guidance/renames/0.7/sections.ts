/**
 * The Upgrade page sections of 0.7.0, newest first: one `const` per heading,
 * without the `## `, which each of the release's fragments names as its
 * entries' `section`.
 */

export const CONVEX_FLOOR = 'The package requires Convex 1.49, and the workflow component moves to 0.5'

// The draft: the sections the 0.7.0 spec adds, in the order of the page.
export const WIRING = 'One file, `backend.ts`, wires the backend'
export const IMPORT_PATHS = 'Nineteen import paths, one per domain'
export const NAMES = 'Exports take plainer names, and a `define` takes the thing itself'
export const BILLING_PIPELINE = 'Billing keeps its own records, and every provider runs one pipeline'
export const FUNCTION_NAMES = 'Every function is `api.backend.<name>`, named for what it does'
export const COMPOSABLE_SHAPE = 'Composables take their subject first, and billing reads one query'
export const COMPONENT_EVENTS = 'Components say what happened, and `error` carries the failure'
export const SAFETY_CHECKS = 'Safety checks refuse what they could not finish'
export const DOCTOR_ABSORBS_STATUS = 'The CLI prints one envelope, and `doctor` absorbs `status`'
export const MODULE_DROPS_AUTH = 'The module drops `auth`, and `authRoute` moves into `pages`'
export const SITE_URL_VARIABLE = 'The site URL variable is `NUXT_PUBLIC_BACKEND_SITE_URL`'
