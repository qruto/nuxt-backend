/**
 * The variables the `backend` component declares for itself
 * (components/backend/convex.config.ts), in the order an app forwards them:
 * `forwardEnv` passes each, and `doctor` checks a `convex.config.ts` of the
 * app's own that lists them by name.
 */
export const FORWARDED_ENV = ['BACKEND_ENVIRONMENT', 'EMAIL_API_KEY', 'EMAIL_FROM', 'EMAIL_WEBHOOK_SECRET', 'MONITORING_DSN', 'STORAGE_ENDPOINT', 'STORAGE_BUCKET', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY'] as const
