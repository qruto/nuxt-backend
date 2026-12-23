import type { Composable } from './shared'

// Email: preferences, the contact form, the support inbox and delivery. The
// index (index.ts) registers what this file lists, in the order the module
// has always registered it.

/** The email preference center and its signed links. */
export const preferences: readonly Composable[] = [
  { name: 'useEmailPreferences', from: './runtime/email/composables/use-email-preferences' },
  { name: 'useEmailLink', from: './runtime/email/composables/use-email-link' },
]

/** The contact form. */
export const contact: readonly Composable[] = [
  { name: 'useContactForm', from: './runtime/email/composables/use-contact-form' },
]

/** The support inbox, for an administrator. */
export const support: readonly Composable[] = [
  { name: 'useAdminInbox', from: './runtime/email/composables/use-admin-inbox' },
]

/** Delivery status, and the development inbox. */
export const delivery: readonly Composable[] = [
  { name: 'useEmailStatus', from: './runtime/email/composables/use-email-status' },
  { name: 'useSandboxInbox', from: './runtime/email/composables/use-sandbox-inbox' },
]
