import type { GenericDataModel } from 'convex/server'
import type { AccessApi, MemberTicketsApi } from '../access/index.js'
import type { Waitlist } from '../access/waitlist/index.js'
import type { AgentsApi } from '../agents/index.js'
import type { Ai } from '../ai/config.js'
import type { Account } from '../auth/account/index.js'
import type { Admin, ReportsApi } from '../auth/admin/index.js'
import type { WebhookLog } from '../auth/admin/webhooks.js'
import type { AuthInstance, setupAuth } from '../auth/index.js'
import type { ReferralsDomain } from '../billing/referrals/index.js'
import type { BillingDomain } from '../billing/types/surface.js'
import type { BackendPresence } from '../data/presence.js'
import type { RestoredApi } from '../data/restored.js'
import type { Storage } from '../data/storage.js'
import type { Email } from '../email/index.js'
import type { Notifications } from '../email/notifications/index.js'
import type { Audit } from '../events/index.js'
import type { Flags } from '../flags/index.js'
import type { FlagDefinitions } from '../flags/rules.js'
import type { ApiKeysApi } from '../keys/index.js'
import type { OutgoingWebhooksApi } from '../webhooks/functions.js'
import type { createFunctions } from './functions.js'
import type { LimitsApi } from './limits.js'
import type { PermissionsApi } from './permissions.js'

/**
 * The packaged functions by name: what `nuxt-backend/api` exports, and what
 * types `api.backend.*` and `internal.backend.*` in an app.
 */
export type PackagedApi
  = & Omit<ReturnType<typeof setupAuth<GenericDataModel>>, keyof AuthInstance<GenericDataModel>>
    & Pick<ReturnType<typeof createFunctions<GenericDataModel>>, 'setUserRole'>
    & Account['api'] & Admin['api'] & ReportsApi & WebhookLog['api'] & Email['api'] & Notifications['api'] & Audit['api']
    & AccessApi & MemberTicketsApi & Waitlist['api'] & Flags<FlagDefinitions>['api'] & LimitsApi & PermissionsApi & RestoredApi & Storage<GenericDataModel>['api']
    & BillingDomain['api'] & Ai['api'] & ReferralsDomain['api'] & BackendPresence['api'] & ApiKeysApi & AgentsApi & OutgoingWebhooksApi
