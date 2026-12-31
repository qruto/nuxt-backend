import type { FindingEntries } from './types'

/**
 * The auth secret and the app origin; under `--prod`, that origin's own, and
 * a gated page and the sign-in proxy probed on it; the first administrator;
 * and the paths the deployment links to, against the pages nuxt.config mounts.
 */
export const AUTH_FINDINGS = {
  'auth-secret': { title: 'Auth secret', fixable: true },
  'site-url': { title: 'App site URL', fixable: true },
  'deployment-auth-secret': { title: 'Deployment AUTH_SECRET', fixable: true },
  'deployment-site-url': { title: 'Deployment SITE_URL', fixable: true },
  // --prod only: production's SITE_URL, and the live site at it.
  'site-url-origin': { title: 'Production site URL' },
  'site-gated-page': { title: 'Gated pages' },
  'site-auth-proxy': { title: 'Sign-in proxy' },
  // --prod only: every required consent links its document.
  'consent-urls': { title: 'Consent documents' },
  // --prod only: the company, address and contacts the packaged legal pages are filled from.
  'legal-details': { title: 'Legal details' },
  // An account with the admin role, read off the deployment; --fix asks for its address.
  'admin-bootstrap': { title: 'First administrator', fixable: true },
  // Accounts whose deletion date passed a day ago, still there: its call went to a function the app no longer deploys. --fix schedules them again.
  'account-deletions': { title: 'Account deletions', prod: 'fail', fixable: true },
  // The deployment's paths (backend:authConfig) against nuxt.config's: the auth route and the pages its emails link to.
  'page-paths': { title: 'Page paths' },
} as const satisfies FindingEntries
