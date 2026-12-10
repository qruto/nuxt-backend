import { httpRouter } from 'convex/server'
import { registerBackendRoutes } from 'nuxt-backend/http'
import { backend } from './backend'

// CUSTOMIZATION: the app's own router, without the managed line. The same
// routes the package mounts (auth, the billing and email events, the metered
// AI stream, the file route, the health), but the inbound webhook endpoints
// live under /hooks/* instead of the default /billing/events and
// /email/events: point the provider dashboards at these paths.
const http = httpRouter()
registerBackendRoutes(http, {
  auth: backend.auth,
  billing: backend.billing,
  email: backend.email,
  ai: backend.ai,
  storage: backend.storage,
  billingPath: '/hooks/billing',
  emailPath: '/hooks/email',
})

export default http
