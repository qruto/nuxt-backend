import type { EmailData, EmailMessage, EmailRenderContext } from '../templates.js'
import { linkBlocks } from '../helpers.js'

/** The `purchaseConfirmation` email: what was bought and when, what the buyer agreed to, and their right to withdraw: until when and where for credits and a plan, or that digital content ended it. */
export function purchaseConfirmation({ email, item, paidAt, plan, withdrawal }: EmailData<'purchaseConfirmation'>, context: EmailRenderContext): EmailMessage {
  const { t } = context
  const at = new Intl.DateTimeFormat(context.locale, { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(paidAt)
  const intro = t('email.purchaseConfirmation.intro', { item, at })
  // The period ends where its last day ends last (UTC-12): the date to act by, wherever the reader is.
  const consent = withdrawal
    ? t(plan ? 'email.purchaseConfirmation.plan' : 'email.purchaseConfirmation.credits', { date: new Intl.DateTimeFormat(context.locale, { dateStyle: 'long', timeZone: 'Etc/GMT+12' }).format(withdrawal.until - 1) })
    : t('email.purchaseConfirmation.consent')
  const link = withdrawal?.url ? context.link(withdrawal.url) : ''
  const receipt = t('email.purchaseConfirmation.receipt')
  return {
    to: email,
    subject: t('email.purchaseConfirmation.subject', { item }),
    blocks: [{ paragraph: intro }, { paragraph: consent }, { paragraph: receipt }, ...linkBlocks(link, t('email.purchaseConfirmation.action'), context)],
    text: [intro, consent, receipt, link].filter(Boolean).join('\n\n'),
    preheader: intro,
  }
}
