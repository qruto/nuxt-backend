import type { EmailData, EmailMessage, EmailRenderContext } from '../templates.js'
import { formatPrice, linkBlocks } from '../helpers.js'

/** The `renewalReminder` email: the plan renews on this date at this price, and the link where it is managed or cancelled. */
export function renewalReminder({ email, plan, amount, currency, interval, intervalCount, renewsAt, manageUrl }: EmailData<'renewalReminder'>, context: EmailRenderContext): EmailMessage {
  const { t } = context
  const date = new Intl.DateTimeFormat(context.locale, { dateStyle: 'long', timeZone: 'UTC' }).format(renewsAt)
  const price = formatPrice(amount, currency, context.locale)
  const every = t(`email.renewalReminder.every.${interval === 'day' || interval === 'week' ? interval : 'month'}`, { count: intervalCount })
  const intro = t('email.renewalReminder.intro', { plan, price, every, date })
  const cancel = t('email.renewalReminder.cancel')
  const link = context.link(manageUrl)
  return {
    to: email,
    subject: t('email.renewalReminder.subject', { plan }),
    blocks: [{ paragraph: intro }, { paragraph: cancel }, ...linkBlocks(link, t('email.renewalReminder.action'), context)],
    text: `${intro}\n\n${cancel}\n\n${link}`,
    preheader: intro,
  }
}
