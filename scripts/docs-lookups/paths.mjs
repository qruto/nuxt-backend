/** Where the lookups live on the site, and the links between them. */
import { COMPOSABLES_PAGE } from '../../website/shared/docs-routes.ts'
import { code, link } from './markdown.mjs'

/** The lookup pages other lookups link to, by route. */
export const PAGES = {
  envVars: '/docs/reference/configuration/environment-variables',
  labels: '/docs/reference/configuration/labels',
  composables: COMPOSABLES_PAGE,
  components: '/docs/reference/components',
  setupHelpers: '/docs/reference/entrypoints#exports-map',
  httpRoutes: '/docs/reference/backend/http-routes',
  cli: '/docs/reference/cli',
  diagnostics: '/docs/reference/cli/diagnostics',
}

/** A finding id, linked to its Diagnostics entry. */
export const diagnosticsLink = id => link(code(id), `${PAGES.diagnostics}#${id}`)
