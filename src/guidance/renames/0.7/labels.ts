import type { Rename } from '../index'
import { BILLING_PIPELINE, COMPOSABLE_SHAPE } from './sections'

/** Where an app sets a label's copy: app config's `backend.labels`, or a `backend.*` message of its locales. */
const COPY = ['app/app.config.ts', 'app.config.ts', 'i18n/locales/*.json', 'locales/*.json']

/** A label key 0.7.0 drops with what it named: the copy an app set for it is read by nothing. */
function gone(key: string, section: string, note: string): Rename {
  const last = key.split('.').at(-1)!
  return { release: '0.7.0', kind: 'label', from: key, to: null, change: 'removed', section, note, scope: COPY, match: `\\b${last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b` }
}

const BENEFITS = 'Polar\'s license keys, downloads and repository access are no benefit the package reads or grants, so nothing shows them'
const OWED = 'a job\'s charge settles through the credit ledger, so no job owes one the admin console retries'
const EXPERIMENTS = 'A/B experiments are cut, and the admin console\'s Experiments view with them'

/**
 * 0.7.0's label keys, batched by the change that dropped them: the keys of
 * the 0.6.0 registry (`LABELS` of `src/convex/labels.ts` at v0.6.0) that
 * the 0.7.0 one lacks. Each is copy an app may have set in app config or a
 * locale's messages; none has a successor.
 */
export const LABEL_RENAMES: readonly Rename[] = [
  ...['settings.files', 'settings.benefitsPortal', 'audit.events.billing.benefit_granted', 'audit.events.billing.benefit_revoked'].map(key => gone(key, BILLING_PIPELINE, BENEFITS)),
  ...['audit.events.job.charge_retried', 'admin.queue.jobs.retryCharge', 'admin.queue.jobs.owed', 'admin.queue.jobs.owedGivenUp'].map(key => gone(key, BILLING_PIPELINE, OWED)),
  gone('legal.data.billingSync', BILLING_PIPELINE, 'the package mounts no billing component of a provider\'s: its own records are the `billing` row'),
  gone('errors.forbidden_provider_owner_only', BILLING_PIPELINE, 'the portal no longer checks the provider\'s own member list: a billing manager, the workspace\'s owner or an admin, opens it, and anyone else is refused as `not_billing_manager`'),
  ...['admin.views.experiments', 'admin.experiments', 'audit.events.experiment.exposed'].map(key => gone(key, COMPOSABLE_SHAPE, EXPERIMENTS)),
]
