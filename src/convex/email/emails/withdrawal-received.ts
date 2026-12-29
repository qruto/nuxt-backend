import type { EmailData, EmailMessage, EmailRenderContext } from '../templates.js'
import { formatPrice } from '../helpers.js'

const DAY_MS = 24 * 60 * 60 * 1000

/** The `withdrawalReceived` email: a person withdrew from a plan, what was paid and used, and until when the refund is owed. */
export function withdrawalReceived({ email, plan, withdrawnAt, subscriptionId, refund: settled }: EmailData<'withdrawalReceived'>, context: EmailRenderContext): EmailMessage {
  const refund = settled === 'unknown' ? null : settled
  const { t, locale } = context
  const date = (at: number, timeStyle?: 'short') => new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle, timeZone: 'UTC' }).format(at)
  const price = (amount: number) => formatPrice(amount, refund?.currency ?? '', locale)
  const intro = t('email.withdrawalReceived.intro', { plan, at: date(withdrawnAt, 'short') })
  const share = () => {
    if (!refund) return []
    const { asked, credits, due } = refund
    const amount = price(due ?? 0)
    if (!asked) return [t('email.withdrawalReceived.whole', { amount })]
    return due === null ? [t('email.withdrawalReceived.agreed')] : [t('email.withdrawalReceived.used', { used: credits.used, total: credits.total, amount })]
  }
  const facts = [
    refund ? t('email.withdrawalReceived.paid', { amount: price(refund.paid) }) : t(settled === 'unknown' ? 'email.withdrawalReceived.unknown' : 'email.withdrawalReceived.unpaid'),
    ...share(),
  ].join(' ')
  const next = t('email.withdrawalReceived.next', { until: date(withdrawnAt + 14 * DAY_MS), id: subscriptionId })
  const paragraphs = [intro, facts, ...(settled === 'unknown' ? [t('email.withdrawalReceived.share')] : []), next]
  return {
    to: email,
    subject: t('email.withdrawalReceived.subject', { plan }),
    blocks: paragraphs.map(paragraph => ({ paragraph })),
    text: paragraphs.join('\n\n'),
    preheader: intro,
  }
}
