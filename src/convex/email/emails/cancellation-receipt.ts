import type { EmailData, EmailMessage, EmailRenderContext } from '../templates.js'
import { linkBlocks } from '../helpers.js'

/** The `cancellationReceipt` email: a cancellation from the cancel page was received, when, what it said, and when the contract ends. */
export function cancellationReceipt(data: EmailData<'cancellationReceipt'>, context: EmailRenderContext): EmailMessage {
  const { email, kind, reason, name, contract, endsOn, receivedAt, plan } = data
  const { t, locale } = context
  const date = (at: number, timeStyle?: 'short') => new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle, timeZone: 'UTC' }).format(at)
  const intro = t('email.cancellationReceipt.intro', { at: date(receivedAt, 'short') })
  const end = !plan
    ? t('email.cancellationReceipt.open')
    : plan.endsAt === null
      ? t('email.cancellationReceipt.period', { plan: plan.name })
      : t('email.cancellationReceipt.ends', { plan: plan.name, date: date(plan.endsAt) })
  const content = [
    t('email.cancellationReceipt.content', { kind: t(`email.cancellationReceipt.kinds.${kind}`), name, email, contract, end: endsOn ? date(Date.parse(endsOn)) : t('email.cancellationReceipt.earliest') }),
    ...(reason ? [t('email.cancellationReceipt.reason', { reason })] : []),
  ].join('\n')
  const paragraphs = [intro, end, ...(plan && kind === 'cause' ? [t('email.cancellationReceipt.cause')] : []), content]
  const undo = t('email.cancellationReceipt.undo')
  const link = plan?.manageUrl ? context.link(plan.manageUrl) : ''
  return {
    to: email,
    subject: t('email.cancellationReceipt.subject'),
    blocks: [
      ...paragraphs.map(paragraph => ({ paragraph })),
      ...(link ? [{ note: undo }, ...linkBlocks(link, t('email.cancellationReceipt.action'), context)] : []),
    ],
    text: [...paragraphs, ...(link ? [`${undo}\n${link}`] : [])].join('\n\n'),
    preheader: `${intro} ${end}`,
  }
}
