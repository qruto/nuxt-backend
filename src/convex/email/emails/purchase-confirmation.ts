import type { EmailData, EmailMessage, EmailRenderContext } from '../templates.js'

/** The `purchaseConfirmation` email: what was bought and when, the consent to immediate access, and the withdrawal right it ends. */
export function purchaseConfirmation({ email, item, paidAt }: EmailData<'purchaseConfirmation'>, context: EmailRenderContext): EmailMessage {
  const { t } = context
  const at = new Intl.DateTimeFormat(context.locale, { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(paidAt)
  const intro = t('email.purchaseConfirmation.intro', { item, at })
  const consent = t('email.purchaseConfirmation.consent')
  const receipt = t('email.purchaseConfirmation.receipt')
  return {
    to: email,
    subject: t('email.purchaseConfirmation.subject', { item }),
    blocks: [{ paragraph: intro }, { paragraph: consent }, { paragraph: receipt }],
    text: `${intro}\n\n${consent}\n\n${receipt}`,
    preheader: intro,
  }
}
