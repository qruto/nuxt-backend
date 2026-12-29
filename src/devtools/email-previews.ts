import { ConvexCliError, runConvex } from '../convex-cli'
import { forceColorScheme } from '../convex/email/scheme'
import { normalizeLocale } from '../convex/core/locale'
import { selectedDeployment } from '../env-push'
import type { DevtoolsEmailPreview, DevtoolsEmailPreviews, DevtoolsEmailPreviewSend } from './rpc-types'
import { keepTheStar } from '../backend-file'

// The DevTools Email tab's previews: the packaged `previewEmails` and
// `sendEmailPreview`, deployed as `backend:<name>`, run with the Convex CLI on
// the dev deployment, so a preview is what that deployment would send (its
// templates, messages, brand and env), and a test send goes out through it.

/** The one value of the deployment's answer the panel shows, as it answered. */
interface PreviewAnswer {
  locales?: unknown
  locale?: unknown
  previews?: Array<Record<string, unknown>>
}

/** Why the deployment cannot be asked, or `null` when it can: a configured dev deployment only. */
async function refusal(rootDir: string): Promise<string | null> {
  const { kind, why } = await selectedDeployment(rootDir)
  if (kind === 'none') return 'No deployment is configured yet (CONVEX_DEPLOYMENT).'
  return why ? `The panel previews email on a dev deployment only. ${why}` : null
}

/**
 * What a failed `convex run` means here: the export missing (the deployment
 * has no such function, as `runConvex` read it off the CLI's whole answer), or anything else, a
 * deployment or a project the CLI cannot find included.
 */
function failure(rootDir: string, error: unknown): { status: 'missing' | 'unavailable', reason: string } {
  if (error instanceof ConvexCliError && error.missingFunction) {
    return { status: 'missing', reason: `The deployment has no preview functions: ${keepTheStar(rootDir)}.` }
  }
  return { status: 'unavailable', reason: `The Convex CLI could not run backend:previewEmails (is the dev deployment running this version?).` }
}

/** One preview as the panel shows it: its light and its dark rendering, whatever the panel's own theme. */
function toPreview(entry: Record<string, unknown>): DevtoolsEmailPreview | null {
  const { key, template, subject, to, html, text, note, variant } = entry
  if (typeof key !== 'string' || typeof template !== 'string' || typeof html !== 'string') return null
  return {
    key,
    template,
    ...(typeof variant === 'string' ? { variant } : {}),
    note: typeof note === 'string' ? note : '',
    to: typeof to === 'string' ? to : '',
    subject: typeof subject === 'string' ? subject : '',
    text: typeof text === 'string' ? text : '',
    html: forceColorScheme(html, 'light'),
    htmlDark: forceColorScheme(html, 'dark'),
  }
}

/**
 * Every packaged email in `locale`, as the dev deployment renders them:
 * `previewEmails`, run with the Convex CLI.
 */
export async function readEmailPreviews(rootDir: string, locale?: string, now: () => number = Date.now): Promise<DevtoolsEmailPreviews> {
  const refused = await refusal(rootDir)
  if (refused) return { status: 'unavailable', reason: refused, readAt: now(), locales: [], previews: [] }
  const wanted = normalizeLocale(locale)
  try {
    const { stdout } = await runConvex(rootDir, ['run', 'backend:previewEmails', JSON.stringify(wanted ? { locale: wanted } : {})], { timeout: 60_000 })
    const answer = JSON.parse(stdout) as PreviewAnswer
    const locales = Array.isArray(answer.locales) ? answer.locales.filter((entry): entry is string => typeof entry === 'string') : []
    return {
      status: 'ok',
      readAt: now(),
      locale: typeof answer.locale === 'string' ? answer.locale : undefined,
      locales,
      previews: (answer.previews ?? []).map(toPreview).filter((entry): entry is DevtoolsEmailPreview => entry !== null),
    }
  }
  catch (error) {
    return { ...failure(rootDir, error), readAt: now(), locales: [], previews: [] }
  }
}

/**
 * Send one preview to a sandbox address through the dev deployment:
 * `sendEmailPreview`, which refuses any address but the provider's
 * sandbox ones.
 */
export async function sendEmailPreview(rootDir: string, options: { key: string, locale?: string }): Promise<DevtoolsEmailPreviewSend> {
  const refused = await refusal(rootDir)
  if (refused) return { status: 'unavailable', reason: refused }
  // The key names a preview; nothing else reaches the command line.
  if (!/^[\w-]{1,64}$/.test(options.key)) return { status: 'unavailable', reason: 'That is not a preview\'s key.' }
  const locale = normalizeLocale(options.locale)
  const to = 'delivered@resend.dev'
  try {
    const { stdout } = await runConvex(rootDir, ['run', 'backend:sendEmailPreview', JSON.stringify({ key: options.key, to, ...(locale ? { locale } : {}) })], { timeout: 60_000 })
    // The CLI prints nothing for a function that answered `null`: an email the deployment did not send.
    const emailId = JSON.parse(stdout || 'null') as unknown
    if (emailId === null) return { status: 'unavailable', reason: 'The preview was not sent: the deployment has no EMAIL_API_KEY. Add it to `.env.local` and run `npx nuxt-backend env push`.' }
    return { status: 'sent', to, ...(typeof emailId === 'string' ? { emailId } : {}) }
  }
  catch (error) {
    const { status, reason } = failure(rootDir, error)
    return { status, reason: status === 'missing' ? reason : `The preview was not sent: the Convex CLI could not run backend:sendEmailPreview.` }
  }
}
