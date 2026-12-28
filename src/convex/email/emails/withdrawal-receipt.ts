import type { EmailData, EmailMessage, EmailRenderContext } from '../templates.js'
import { formatPrice } from '../helpers.js'

/** The `withdrawalReceipt` email: the withdrawal from this plan or credit pack was received on this date, at this time, and what follows. */
export function withdrawalReceipt({ email, plan, withdrawnAt, pack }: EmailData<'withdrawalReceipt'>, context: EmailRenderContext): EmailMessage {
  const { t } = context
  const at = new Intl.DateTimeFormat(context.locale, { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(withdrawnAt)
  const intro = t('email.withdrawalReceipt.intro', { plan, at })
  const next = !pack
    ? t('email.withdrawalReceipt.next')
    : pack.refund === null
      ? t('email.withdrawalReceipt.nextPackOpen')
      : t('email.withdrawalReceipt.nextPack', { amount: formatPrice(pack.refund, pack.currency, context.locale) })
  return {
    to: email,
    subject: t('email.withdrawalReceipt.subject', { plan }),
    blocks: [{ paragraph: intro }, { paragraph: next }],
    text: `${intro}\n\n${next}`,
    preheader: intro,
  }
}
