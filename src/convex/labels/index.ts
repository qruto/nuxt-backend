// Every string the package writes for people, as message templates keyed by
// name, in English: one module per group under groups/, gathered here.
// Runtime-neutral (no Vue, no Convex), so an email rendered in a Convex
// function and a page rendered in Vue read the same strings. The syntax is
// vue-i18n's (labels/format.ts), so a label moves into an app's @nuxtjs/i18n
// messages unchanged. A packaged component renders no word that is not here:
// `test/unit/label-literals.test.ts` fails on one, and
// `test/unit/labels.test.ts` compiles every message the way vue-i18n does.
//
// The Vue runtime never imports this file: `useLabels(group)` reads the one
// group it names (src/runtime/core/utils/label-registry.ts), so a page ships
// the words of the components it shows and no more. The emails read it whole.

import { type LabelTree, type Translate, translator } from './format.js'
import auth from './groups/auth.js'
import profile from './groups/profile.js'
import security from './groups/security.js'
import account from './groups/account.js'
import reauthenticate from './groups/reauthenticate.js'
import invitation from './groups/invitation.js'
import connect from './groups/connect.js'
import connectedApps from './groups/connectedApps.js'
import pricing from './groups/pricing.js'
import settings from './groups/settings.js'
import apiKeys from './groups/apiKeys.js'
import webhooks from './groups/webhooks.js'
import history from './groups/history.js'
import usage from './groups/usage.js'
import audit from './groups/audit.js'
import admin from './groups/admin.js'
import impersonation from './groups/impersonation.js'
import maintenance from './groups/maintenance.js'
import announcement from './groups/announcement.js'
import deletion from './groups/deletion.js'
import credits from './groups/credits.js'
import upgrade from './groups/upgrade.js'
import cancelFlow from './groups/cancelFlow.js'
import withdrawal from './groups/withdrawal.js'
import cancelPage from './groups/cancelPage.js'
import referral from './groups/referral.js'
import pastDue from './groups/pastDue.js'
import quota from './groups/quota.js'
import gift from './groups/gift.js'
import access from './groups/access.js'
import unavailable from './groups/unavailable.js'
import waitlist from './groups/waitlist.js'
import report from './groups/report.js'
import legal from './groups/legal.js'
import consent from './groups/consent.js'
import connection from './groups/connection.js'
import upload from './groups/upload.js'
import notifications from './groups/notifications.js'
import preferences from './groups/preferences.js'
import contact from './groups/contact.js'
import shell from './groups/shell.js'
import onboarding from './groups/onboarding.js'
import activation from './groups/activation.js'
import source from './groups/source.js'
import feedback from './groups/feedback.js'
import ai from './groups/ai.js'
import errors from './groups/errors.js'
import email from './groups/email.js'

export { findLabel, formatLabel, type LabelParams, type LabelTree, type Translate } from './format.js'

/**
 * A {@link Translate} over the English defaults. An unknown key comes back as
 * the key itself, the way vue-i18n shows a missing message.
 */
export function createTranslate(labels: LabelTree = LABELS): Translate {
  return translator(labels)
}

/**
 * The English defaults, by group: one group per packaged component (its page
 * reads the same group), plus `errors` and `email`. An app overrides a key
 * as `labels.<group>.<key>` in `appConfig.backend`, or translates it as the
 * `backend.<group>.<key>` message of `@nuxtjs/i18n`.
 */
export const LABELS = {
  auth,
  profile,
  security,
  account,
  reauthenticate,
  invitation,
  connect,
  connectedApps,
  pricing,
  settings,
  apiKeys,
  webhooks,
  history,
  usage,
  audit,
  admin,
  impersonation,
  maintenance,
  announcement,
  deletion,
  credits,
  upgrade,
  cancelFlow,
  withdrawal,
  cancelPage,
  referral,
  pastDue,
  quota,
  gift,
  access,
  unavailable,
  waitlist,
  report,
  legal,
  consent,
  connection,
  upload,
  notifications,
  preferences,
  contact,
  shell,
  onboarding,
  activation,
  source,
  feedback,
  ai,
  errors,
  email,
} satisfies LabelTree

/** The English defaults' shape: every group and key the package renders. */
export type BackendLabels = typeof LABELS

/** One label group: a packaged component's, or `errors` or `email`. */
export type LabelGroup = keyof BackendLabels

/** A label tree with every key optional, as an app writes its overrides. */
export type LabelOverrides<T> = { [K in keyof T]?: T[K] extends string ? string : LabelOverrides<T[K]> }

/** The words of a notification kind of the app's own, under its type without `app.` (`strip_ready`). */
export interface AppNotificationLabels {
  title?: string
  body?: string
  /** For a notification about the reader's own account (`billTo: 'user'`), read before `title`. */
  titleYours?: string
  /** For a notification about the reader's own account, read before `body`. */
  bodyYours?: string
}

/** The sentences of the app's own events on the activity trail, by the parts of their type after `app.`: `{ strip_ready: 'A strip is ready' }`. */
export interface AppEventLabels {
  [part: string]: string | AppEventLabels | undefined
}

/**
 * The labels an app sets, as `appConfig.backend.labels` holds them: every
 * group and key of `BackendLabels`, each optional, and the app's own
 * keys where a group reads them: a kind of its own in `notifications`
 * (`strip_ready: { title, body }`), a refusal's sentence `<code>_<reason>`
 * in `errors`, a checklist task's label in `activation`, the sentence of
 * an event of its own under `audit.events.app`. The module carries them to
 * the backend in `config.generated.ts`, which `defineBackend` reads, so the
 * emails and notifications say what the pages say.
 */
export type AppLabels = LabelOverrides<Omit<BackendLabels, 'notifications' | 'errors' | 'activation' | 'audit'>> & {
  notifications?: LabelOverrides<BackendLabels['notifications']> & { [kind: string]: string | AppNotificationLabels | { [kind: string]: AppNotificationLabels | undefined } | undefined }
  errors?: LabelOverrides<BackendLabels['errors']> & { [reason: string]: string | undefined }
  activation?: LabelOverrides<BackendLabels['activation']> & { [task: string]: string | undefined }
  audit?: LabelOverrides<BackendLabels['audit']> & { events?: { app?: AppEventLabels } }
}

/** One group's overrides, as a component's `labels` prop or `appConfig.backend.labels.<group>` takes them. */
export type LabelGroupOverrides<G extends LabelGroup> = LabelOverrides<BackendLabels[G]>

/** The dotted keys of a label tree: `passkeySignIn`, `trial.day`. */
export type LabelKey<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${LabelKey<T[K]>}`
}[keyof T & string]
