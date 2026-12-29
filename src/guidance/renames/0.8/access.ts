import type { Rename } from '../index'
import { CLOSED_ACCESS, PASSWORD_ADDRESS, PREVIEW_ADMINS } from './sections'

/** What 0.8.0 no longer admits while an app is closed, on a preview with a public inbox, or before an address is confirmed. */
export const ACCESS_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'option', from: 'memberTickets.chain', to: 'memberTickets.chain', change: 'reshaped', section: CLOSED_ACCESS, note: 'without it, an account a member brought in brings in nobody, by a link or by a workspace invitation; 0.7 stopped only a chain of one kind' },
  { release: '0.8.0', kind: 'env', from: 'EMAIL_DEV_INBOX=1', to: 'EMAIL_DEV_INBOX=1', change: 'reshaped', section: PREVIEW_ADMINS, note: 'only on a preview: administrators sign in there with a passkey, on a passkey-only account', scope: ['.env', '.env.*', '.github/workflows/*.yml', 'package.json'], match: '\\bEMAIL_DEV_INBOX\\b' },
  { release: '0.8.0', kind: 'option', from: 'emailAndPassword.requireEmailVerification', to: 'emailAndPassword.requireEmailVerification', change: 'reshaped', section: PASSWORD_ADDRESS, note: 'true unless the app sets it: an account made with a password signs in once a code confirms its address' },
]
