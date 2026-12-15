/**
 * The event registry: the audit log, the funnel and activation, the names of `nuxt-backend/events`. The trail is wired by `defineBackend({ events })` (`nuxt-backend/server`).
 *
 * @module
 */
export type { AdminFunnel, FunnelStep } from '../auth/admin/index.js'
export { BACKEND_EVENTS, defineActivation, vBackendEvent } from '../events/index.js'
export type { Activation, ActivationTask, ActivationView, AppEventType, AuditEntry, AuditPage, BackendEventData, BackendEventInput, BackendEventType, Campaign, BackendEvent, Source } from '../events/index.js'
export type { AuditOptions } from '../core/options.js'
