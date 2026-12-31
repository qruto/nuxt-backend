import type { BACKEND_LABEL_GROUPS, LabelTree } from './format.js'
import credits from './groups/credits.js'
import email from './groups/email.js'
import notifications from './groups/notifications.js'
import onboarding from './groups/onboarding.js'

/**
 * The English of the label groups the backend renders. The other groups are
 * the pages' words: they stay out of here, and so out of every Convex
 * function's bundle.
 */
export const BACKEND_LABELS = { email, notifications, onboarding, credits } satisfies Record<(typeof BACKEND_LABEL_GROUPS)[number], LabelTree>
