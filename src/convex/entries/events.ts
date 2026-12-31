/**
 * The event registry: the audit log, the funnel and activation, the names of `nuxt-backend/events`. The trail is wired by `defineBackend({ events })` (`nuxt-backend/server`).
 *
 * @module
 */
export type { AdminFunnel, FunnelStep } from '../auth/admin/index.js'
export { defineActivation, vBackendEvent } from '../events/index.js'
export type { Activation, ActivationTask, AppEventType, AuditEntry, AuditPage, BackendEventData, BackendEventInput, BackendEventType, Campaign, BackendEvent, Source } from '../events/index.js'
export type { EventsOptions } from '../core/options.js'
export { vWebhookDelivery, vWebhookEndpoint } from '../webhooks/rules.js'
export type { BackendWebhooks, OutgoingDelivery, WebhookEndpoint, WebhookEvent, WebhookEventDefinition, WebhookSend, WebhooksOptions } from '../webhooks/index.js'
