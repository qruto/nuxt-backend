import type { Rename } from '../index'
import { EMAIL_STARTS, MAIL_PICTURES, SEQUENCE_RUNS } from './sections'

/** What a lifecycle email needs from 0.8.0 on, where 0.7 took it and never sent it. */
export const LIFECYCLE_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'option', from: 'creditsLow', to: 'creditsLow, with ai.credits.lowBalanceThreshold', change: 'reshaped', section: EMAIL_STARTS, note: 'without the threshold the push fails: 0.7 took the flow and never sent it', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bcreditsLow\\b' },
  { release: '0.8.0', kind: 'option', from: 'checkoutAbandoned', to: 'checkoutAbandoned, with billing.lifecycle.abandonedCheckout', change: 'reshaped', section: EMAIL_STARTS, note: 'without that option the push fails: 0.7 took the flow and never sent it', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bcheckoutAbandoned\\b' },
]

/** How long a sequence's run can be read: only an app that keeps a run's id has to know. */
export const SEQUENCE_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'export', from: 'backend.email.defineSequence({ args, steps })', to: 'backend.email.defineSequence({ args, steps })', change: 'reshaped', section: SEQUENCE_RUNS, note: 'only where you read a run by its id later: a finished run is removed within a day, and an erased account\'s at once, so `backend.workflows.status` then throws. Remove the runs of a sequence you no longer send yourself', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bdefineSequence\\(' },
]

/** What a received email's HTML holds: only an app that shows its pictures has to know. */
export const INBOUND_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'option', from: 'message.html', to: 'message.html with cid: pictures', change: 'reshaped', section: MAIL_PICTURES, note: 'a picture inside the mail is `<img src="cid:…">`, no longer a `data:` address: ask Resend for the message\'s attachments and put each in place of its `cid:`', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\b(?:onReply|onWorkspaceMail)\\b' },
]
