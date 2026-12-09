import type { Policy } from './types'

/** What the scaffold's `email.ts` exports (index.ts, `POLICIES`). */
export const emailPolicies: Record<string, Policy> = {
  // email.ts. `getSandboxInbox`, public by design (a sandbox address's mail,
  // for demos and e2e runs), is not in the scaffold: only the website
  // re-exports it.
  'email:getEmailStatus': {
    access: 'authed',
    byDesign: 'The email id is the capability: `send` returns it to server code, and the status carries no recipient or body.',
  },
  // The preference center: the account's own topics, never an administrator's
  // to change for it, and the links in an email, whose signed token is the
  // authorization.
  'email:getEmailPreferences': { access: 'authed', impersonation: 'refused' },
  'email:setEmailTopic': { access: 'authed', impersonation: 'refused' },
  'email:unsubscribeAllTopics': { access: 'authed', impersonation: 'refused' },
  'email:recordTimeZone': { access: 'authed', impersonation: 'refused' },
  'email:getEmailLink': {
    access: 'public',
    byDesign: 'What an unsubscribe or confirmation link names: the signed token is the authorization, and the answer is the topic\'s words and whether it is still subscribed, never an address.',
  },
  'email:unsubscribeByLink': {
    access: 'public',
    byDesign: 'The one-click unsubscribe works without a sign-in, as RFC 8058 needs: the signed token names the contact and the topic, and it can only take mail away.',
  },
  'email:confirmEmailTopic': {
    access: 'public',
    byDesign: 'A double opt-in\'s confirmation link works without a sign-in: the signed, expiring token names the contact and the topic it asked for.',
  },
  // Announcements: every signed-in page shows the live ones; the console and
  // its writes are an administrator's, in person.
  'email:getAnnouncements': {
    access: 'public',
    byDesign: 'The live notices every signed-in account sees, less the ones the caller dismissed; a signed-out caller reads an empty list.',
  },
  'email:dismissAnnouncement': { access: 'authed', impersonation: 'refused' },
  'email:getAnnouncementsConsole': { access: 'admin', impersonation: 'refused' },
  'email:publishAnnouncement': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'email:endAnnouncement': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'email:previewAnnouncement': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'email:sendAnnouncement': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'email:cancelAnnouncement': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  // Suppressions: the provider's list, mirrored, and its lift, an administrator's in person.
  'email:getSuppressions': { access: 'admin', impersonation: 'refused' },
  'email:liftSuppression': { access: 'admin', impersonation: 'refused', recentSignIn: true },
}

/** What an app gets from `email:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const emailOptInPolicies: Record<string, Policy> = {
  // billing.ts: the delivery log's old place, before it moved to webhooks.ts.

  // email.ts: every setupEmail carries the contact form, the dev inbox and
  // the support inbox, which the starter does not re-export.
  'email:submitContactMessage': {
    access: 'public',
    impersonation: 'refused',
    byDesign: 'The contact form takes messages from anyone, behind the bot check and the per-address limit; an administrator acting as an account is refused, so no message is stored as words the account never wrote.',
  },
  'email:getSandboxInbox': {
    access: 'public',
    byDesign: 'The dev inbox for test addresses, published only with EMAIL_DEV_INBOX set and never in production; anywhere else it answers an empty list.',
  },
  'email:getInboxConsole': { access: 'admin', impersonation: 'refused' },
  'email:replyToInbox': { access: 'admin', impersonation: 'refused', recentSignIn: true },
}
