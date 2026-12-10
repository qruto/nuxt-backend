/**
 * The event registry: the audit log, the funnel and activation, the names of `nuxt-backend/events`. The trail is wired by `defineBackend({ events })` (`nuxt-backend/server`).
 *
 * @module
 */
export type { FunnelBreakdownRow, FunnelCohort, FunnelDimension, FunnelReport, FunnelStep, PersonStep } from '../auth/admin/index.js'
export { BACKEND_EVENTS, defineActivation, vBackendEvent } from '../events/index.js'
export type { Activation, ActivationScope, ActivationTask, ActivationTaskView, ActivationView, AppEventType, AuditCtx, AuditEntry, AuditPage, AuditParty, BackendEventActor, BackendEventData, BackendEventDefinition, BackendEventInput, BackendEventType, CampaignTouch, EventChannel, EventDataValue, EventDeliveries, EventFieldsOf, EventFieldType, EventFieldValue, EventReader, EventScope, RecordedBackendEvent, SourceView } from '../events/index.js'
export type { AuditOptions } from '../core/options.js'
