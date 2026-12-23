import { cronJobs } from 'convex/server'
import { internal } from './_generated/api.js'
import { ALERTS_JOB } from './alerts.js'
import { MAINTENANCE_INTERVAL_MS, MAINTENANCE_JOB } from './maintenance.js'
import { SIGNED_URL_REFRESH_MS } from '../../data/files.js'

// The component's own schedule: it runs wherever the component is mounted,
// so an app never schedules the backend's housekeeping itself. Each pass is
// batched and resumes itself (maintenance.ts), and checks in to its monitor
// once its last task finishes (monitoring.ts).
const crons = cronJobs()

crons.interval(MAINTENANCE_JOB, { minutes: MAINTENANCE_INTERVAL_MS / 60_000 }, internal.maintenance.run, {})
// A run is a billed function call even when it finds nothing to do, and every
// app pays for these around the clock: keep them rare, and have what must be
// prompt schedule itself while there is work, as the job queue does. What an
// idle app spends is counted in test/convex-component/idle-calls.test.ts.

// The job queue's sweep: a stalled job failed, a waiting one started. It runs
// every minute on its own while the queue has work (jobs.ts); this hourly run
// is its backstop. A read and nothing more on an idle queue.
crons.interval('job queue sweep', { hours: 1 }, internal.jobs.sweep, {})
// Lifecycle email: the flows' steps that came due. A read and nothing more without a flow.
crons.interval('lifecycle email', { minutes: 15 }, internal.lifecycle.sweep, {})
// The alerts: the email quota and the day's AI spend, on a deployment that checks in. A read and nothing more elsewhere.
crons.interval(ALERTS_JOB, { hours: 1 }, internal.alerts.check, {})

// Gifts: a delivery dated for now, the week's reminder and the steps of every plan pass. A read and nothing more without a gift sold.
crons.interval('gift sweep', { hours: 1 }, internal.gifts.sweep, {})

// Referrals: the rewards whose hold has ended. A read and nothing more without a program.
crons.interval('referral sweep', { hours: 1 }, internal.referrals.sweep, {})

// The webhook log: rows, and with them the claims of deliveries, older than 30 days. A read and nothing more on a quiet day.
crons.interval('webhook log prune', { hours: 1 }, internal.webhooks.trim, {})

// The URL clock: a live query that signed a file's URL runs again, so its page never holds an expired one. One write.
crons.interval('signed URL clock', { minutes: SIGNED_URL_REFRESH_MS / 60_000 }, internal.storage.tickUrlClock, {})

export default crons
