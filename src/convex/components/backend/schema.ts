import { defineSchema, type SchemaDefinition } from 'convex/server'
import { tables, accountTables, consentTables, deviceTables } from './schema/auth.tables.js'
import { billingTables, referralTables } from './schema/billing.tables.js'
import { emailTables, inboundTables, notificationTables, preferenceTables, announcementTables, lifecycleTables, suppressionTables } from './schema/email.tables.js'
import { aiTables, jobTables, reportTables } from './schema/ai.tables.js'
import { storageTables } from './schema/data.tables.js'
import { accessTables, waitlistTables } from './schema/access.tables.js'
import { agentTables } from './schema/agents.tables.js'
import { apiKeyTables } from './schema/keys.tables.js'
import { flagTables } from './schema/flags.tables.js'
import { auditTables, funnelTables } from './schema/events.tables.js'
import { webhookTables, maintenanceTables, monitoringTables } from './schema/core.tables.js'
import { outgoingTables } from './schema/webhooks.tables.js'

// The tables and their validators live in schema/, one file per domain; every name is exported from here.
export * from './schema/auth.tables.js'
export * from './schema/billing.tables.js'
export * from './schema/email.tables.js'
export * from './schema/ai.tables.js'
export * from './schema/data.tables.js'
export * from './schema/access.tables.js'
export * from './schema/agents.tables.js'
export * from './schema/flags.tables.js'
export * from './schema/events.tables.js'
export * from './schema/core.tables.js'
export * from './schema/keys.tables.js'
export * from './schema/webhooks.tables.js'

/** Auth-only schema — passed to Better Auth's `createApi` in `adapter.ts`. */
export const authSchema: SchemaDefinition<typeof tables, true> = defineSchema(tables)

/** Every table, named by its group: inferred, the declarations would spell each table out once more. */
type Tables = typeof tables & typeof billingTables & typeof aiTables & typeof webhookTables & typeof emailTables & typeof maintenanceTables & typeof auditTables & typeof flagTables & typeof accountTables & typeof consentTables & typeof inboundTables & typeof accessTables & typeof waitlistTables & typeof referralTables & typeof storageTables & typeof jobTables & typeof notificationTables & typeof preferenceTables & typeof announcementTables & typeof lifecycleTables & typeof monitoringTables & typeof reportTables & typeof suppressionTables & typeof deviceTables & typeof funnelTables & typeof apiKeyTables & typeof outgoingTables & typeof agentTables

/** Full component schema: auth + billing cache + AI plumbing + webhook log + email plumbing + maintenance + the audit trail + flags + export and erasure + the contact form and inbound mail + launch access + the waitlist + the referral program + files + the job queue + notifications + email preferences + announcements + lifecycle email + the growth funnel + API keys + outgoing webhooks + connected AI assistants. */
const schema: SchemaDefinition<Tables, true> = defineSchema({ ...tables, ...billingTables, ...aiTables, ...webhookTables, ...emailTables, ...maintenanceTables, ...auditTables, ...flagTables, ...accountTables, ...consentTables, ...inboundTables, ...accessTables, ...waitlistTables, ...referralTables, ...storageTables, ...jobTables, ...notificationTables, ...preferenceTables, ...announcementTables, ...lifecycleTables, ...monitoringTables, ...reportTables, ...suppressionTables, ...deviceTables, ...funnelTables, ...apiKeyTables, ...outgoingTables, ...agentTables })
export default schema
