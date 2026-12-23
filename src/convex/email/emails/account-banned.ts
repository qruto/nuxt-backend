import type { EmailData, EmailMessage, EmailRenderContext } from '../templates.js'
import { linkBlocks } from '../helpers.js'

/**
 * The `accountBanned` email: the statement of reasons to a person an
 * administrator banned (DSA Art. 17): until when, the reason or that it is
 * withheld, that a person decided it, and how to contest it, with the link
 * to the privacy policy, which names the app's contact.
 */
export function accountBanned({ email, reason, until, contactUrl }: EmailData<'accountBanned'>, context: EmailRenderContext): EmailMessage {
  const { t } = context
  const date = until === undefined ? '' : new Intl.DateTimeFormat(context.locale, { dateStyle: 'long', timeStyle: 'long', timeZone: 'UTC' }).format(until)
  const intro = until === undefined ? t('email.accountBanned.intro') : t('email.accountBanned.introUntil', { date })
  const facts = [reason ? t('email.accountBanned.reason', { reason }) : t('email.accountBanned.withheld'), t('email.accountBanned.person')].join(' ')
  const contest = t('email.accountBanned.contest')
  const redress = t('email.accountBanned.redress')
  const link = context.link(contactUrl)
  return {
    to: email,
    subject: t('email.accountBanned.subject'),
    blocks: [{ paragraph: intro }, { paragraph: facts }, { paragraph: contest }, ...linkBlocks(link, t('email.accountBanned.action'), context), { note: redress }],
    text: `${intro}\n\n${facts}\n\n${contest}\n${link}\n\n${redress}`,
    preheader: intro,
  }
}
