import type { Policy } from './types'

/** What the scaffold's `email.ts` exports (index.ts, `POLICIES`). */
export const emailPolicies: Record<string, Policy> = {
  // email.ts. `getSandboxInbox`, public by design (a sandbox address's mail,
  // for demos and e2e runs), is not in the scaffold: only the website
  // re-exports it.
  // A recipient's own email, by the account's address (an administrator in
  // person reads any): an id that leaked names no one else's status.
  'backend:getEmailStatus': { access: 'authed', owned: true },
  // The preference center: the account's own topics, never an administrator's
  // to change for it, and the links in an email, whose signed token is the
  // authorization.
  'backend:getEmailPreferences': { access: 'authed', impersonation: 'refused' },
  'backend:setEmailTopic': { access: 'authed', impersonation: 'refused' },
  'backend:unsubscribeAllTopics': { access: 'authed', impersonation: 'refused' },
  'backend:recordTimeZone': { access: 'authed', impersonation: 'refused' },
  'backend:getEmailLink': {
    access: 'public',
    byDesign: 'What an unsubscribe or confirmation link names: the signed token is the authorization, and the answer is the topic\'s words and whether it is still subscribed, never an address.',
  },
  'backend:unsubscribeByLink': {
    access: 'public',
    byDesign: 'The one-click unsubscribe works without a sign-in, as RFC 8058 needs: the signed token names the contact and the topic, and it can only take mail away.',
  },
  'backend:confirmEmailTopic': {
    access: 'public',
    byDesign: 'A double opt-in\'s confirmation link works without a sign-in: the signed, expiring token names the contact and the topic it asked for.',
  },
  // Announcements: every signed-in page shows the live ones; the console and
  // its writes are an administrator's, in person.
  'backend:listAnnouncements': {
    access: 'public',
    byDesign: 'The live notices every signed-in account sees, less the ones the caller dismissed; a signed-out caller reads an empty list.',
  },
  'backend:dismissAnnouncement': { access: 'authed', impersonation: 'refused' },
  'backend:getAdminAnnouncements': { access: 'admin', impersonation: 'refused' },
  'backend:publishAnnouncement': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'backend:endAnnouncement': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'backend:previewAnnouncement': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'backend:sendAnnouncement': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'backend:cancelAnnouncement': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  // Suppressions: the provider's list, mirrored, and its lift, an administrator's in person.
  'backend:listAdminSuppressions': { access: 'admin', impersonation: 'refused' },
  'backend:liftSuppression': { access: 'admin', impersonation: 'refused', recentSignIn: true },
}

/** What an app gets from `email:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const emailOptInPolicies: Record<string, Policy> = {
  // billing.ts: the delivery log's old place, before it moved to webhooks.ts.

  // email.ts: every setupEmail carries the contact form, the dev inbox and
  // the support inbox, which the starter does not re-export.
  'backend:submitContactMessage': {
    access: 'public',
    impersonation: 'refused',
    byDesign: 'The contact form takes messages from anyone, behind the bot check and the per-address limit; an administrator acting as an account is refused, so no message is stored as words the account never wrote.',
  },
  'backend:getSandboxInbox': {
    access: 'public',
    byDesign: 'The dev inbox for test addresses, published only with EMAIL_DEV_INBOX set and never in production; anywhere else it answers an empty list.',
  },
  'backend:getAdminInbox': { access: 'admin', impersonation: 'refused' },
  'backend:replyToInbox': { access: 'admin', impersonation: 'refused', recentSignIn: true },
}
