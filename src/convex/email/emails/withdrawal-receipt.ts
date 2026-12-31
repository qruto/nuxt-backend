import type { EmailData, EmailMessage, EmailRenderContext } from '../templates.js'
import { formatPrice } from '../helpers.js'

/** The `withdrawalReceipt` email: the withdrawal from this plan or credit pack was received on this date, at this time, and what goes back. */
export function withdrawalReceipt({ email, kind, item, withdrawnAt, refund }: EmailData<'withdrawalReceipt'>, context: EmailRenderContext): EmailMessage {
  const { t, locale } = context
  const at = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(withdrawnAt)
  const intro = t('email.withdrawalReceipt.intro', { item, at })
  const next = refund
    ? t(`email.withdrawalReceipt.${kind}`, { amount: formatPrice(refund.amount, refund.currency, locale) })
    : t(`email.withdrawalReceipt.${kind}Open`)
  return {
    to: email,
    subject: t('email.withdrawalReceipt.subject', { item }),
    blocks: [{ paragraph: intro }, { paragraph: next }],
    text: `${intro}\n\n${next}`,
    preheader: intro,
  }
}
