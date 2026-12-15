import type { EmailData, EmailMessage, EmailRenderContext } from '../templates.js'
import { linkBlocks } from '../helpers.js'

/**
 * The `invite` email: who invites the person to which workspace, in which
 * role, and the link that accepts. Both names are the inviter's own text,
 * mailed from the app's domain, so they come with every link and domain taken
 * out. A workspace name that was nothing else is empty, and leaves the
 * sentences that name none.
 */
export function invite({ email, url, inviterName, inviterEmail, workspaceName, role }: EmailData<'invite'>, context: EmailRenderContext): EmailMessage {
  const { t } = context
  const inviter = inviterName || inviterEmail
  const intro = workspaceName ? t('email.invite.intro', { inviter, workspace: workspaceName, role }) : t('email.invite.introUnnamed', { inviter, role })
  const link = context.link(url)
  return {
    to: email,
    subject: workspaceName ? t('email.invite.subject', { workspace: workspaceName }) : t('email.invite.subjectUnnamed'),
    blocks: [{ paragraph: intro }, ...linkBlocks(link, t('email.invite.action'), context)],
    text: `${intro}\n\n${link}`,
    preheader: intro,
  }
}
