/**
 * Why a delivery the routes answered without running it whole was answered
 * so, as its log row's note: a code, never an error's message (S9), since
 * administrators read the log in a browser.
 *
 * - `handler_threw` — a handler of a verified delivery threw.
 * - `verify_threw` — the signature check itself failed to run.
 * - `tracking_failed` — the email's delivery status could not be updated.
 * - `component_secret_missing` — the backend component has no
 *   `EMAIL_WEBHOOK_SECRET` although the app does.
 * - `component_refused` — the backend component answered a status the
 *   route does not expect.
 * - `in_flight` — a redelivery that arrived while its claim's handlers ran
 *   (`409`).
 * - `outside_window` — a billing delivery signed outside its provider's
 *   time window (`stale`).
 * - `unreadable_object` — a billing delivery naming objects the adapter
 *   could not read (`unreadable`); the row lists them apart from the note.
 * - `entity_refused` — a billing delivery whose entity is not its
 *   customer's, or not the app's (`refused`, S15).
 */
export const WEBHOOK_NOTES = [
  'handler_threw',
  'verify_threw',
  'tracking_failed',
  'component_secret_missing',
  'component_refused',
  'in_flight',
  'outside_window',
  'unreadable_object',
  'entity_refused',
] as const

/** One of {@link WEBHOOK_NOTES}. */
export type WebhookNote = typeof WEBHOOK_NOTES[number]
