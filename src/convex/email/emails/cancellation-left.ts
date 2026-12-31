import type { EmailData, EmailMessage, EmailRenderContext } from '../templates.js'

/** The `cancellationLeft` email: what is left to the team of a cancellation from the cancel page, and what the person sent. */
export function cancellationLeft(data: EmailData<'cancellationLeft'>, context: EmailRenderContext): EmailMessage {
  const { email, from, left, kind, reason, name, contract, endsOn, receivedAt, plan, subscriptionId } = data
  const { t, locale } = context
  const date = (at: number, timeStyle?: 'short') => new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle, timeZone: 'UTC' }).format(at)
  const ends = plan?.scheduled && plan.endsAt !== null ? date(plan.endsAt) : undefined
  const paragraphs = [
    t('email.cancellationLeft.intro', { at: date(receivedAt, 'short') }),
    t(`email.cancellationLeft.reasons.${left}`),
    ...(plan ? [t(ends ? 'email.cancellationLeft.planEnds' : 'email.cancellationLeft.plan', { plan: plan.name, id: subscriptionId ?? '', date: ends ?? '' })] : []),
    [
      t('email.cancellationReceipt.content', { kind: t(`email.cancellationReceipt.kinds.${kind}`), name, email: from, contract, end: endsOn ? date(Date.parse(endsOn)) : t('email.cancellationReceipt.earliest') }),
      ...(reason ? [t('email.cancellationReceipt.reason', { reason })] : []),
    ].join('\n'),
    t('email.cancellationLeft.next'),
  ]
  return {
    to: email,
    subject: t('email.cancellationLeft.subject'),
    blocks: paragraphs.map(paragraph => ({ paragraph })),
    text: paragraphs.join('\n\n'),
    preheader: paragraphs[0],
  }
}
