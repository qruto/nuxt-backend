import type { EmailData, EmailMessage, EmailRenderContext } from '../templates.js'

/** The `reportReceived` email: something was reported, how urgent it is and whether it is hidden already. Never who reported it, nor what they wrote. */
export function reportReceived({ email, reason, urgent, title, held, siteUrl }: EmailData<'reportReceived'>, context: EmailRenderContext): EmailMessage {
  const { t } = context
  const intro = t(reason === 'child_abuse' ? 'email.reportReceived.childAbuse' : reason === 'intimate' ? 'email.reportReceived.intimate' : 'email.reportReceived.intro')
  const facts = [
    title ? t('email.reportReceived.title', { title }) : t('email.reportReceived.unplaced'),
    ...(held ? [t('email.reportReceived.held')] : []),
  ].join(' ')
  const next = t('email.reportReceived.next', { site: siteUrl })
  return {
    to: email,
    subject: t(urgent ? 'email.reportReceived.urgent' : 'email.reportReceived.subject'),
    blocks: [{ paragraph: intro }, { paragraph: facts }, { paragraph: next }],
    text: `${intro}\n\n${facts}\n\n${next}`,
    preheader: intro,
  }
}
