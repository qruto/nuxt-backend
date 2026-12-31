import type { EmailData, EmailMessage, EmailRenderContext } from '../templates.js'
import { formatPrice } from '../helpers.js'

const DAY_MS = 24 * 60 * 60 * 1000

/** The `withdrawalRefundDue` email: the refund of a withdrawal that did not go out by itself, why, how much, and until when it is due. */
export function withdrawalRefundDue({ email, item, id, withdrawnAt, refund, reason }: EmailData<'withdrawalRefundDue'>, context: EmailRenderContext): EmailMessage {
  const { t, locale } = context
  const date = (at: number, timeStyle?: 'short') => new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle, timeZone: 'UTC' }).format(at)
  const why = t(`email.withdrawalRefundDue.reasons.${reason}`)
  const paragraphs = [
    t('email.withdrawalRefundDue.intro', { item, at: date(withdrawnAt, 'short') }),
    refund ? `${why} ${t('email.withdrawalRefundDue.amount', { amount: formatPrice(refund.amount, refund.currency, locale) })}` : why,
    t('email.withdrawalRefundDue.next', { until: date(withdrawnAt + 14 * DAY_MS), id }),
  ]
  return {
    to: email,
    subject: t('email.withdrawalRefundDue.subject', { item }),
    blocks: paragraphs.map(paragraph => ({ paragraph })),
    text: paragraphs.join('\n\n'),
    preheader: paragraphs[0],
  }
}
