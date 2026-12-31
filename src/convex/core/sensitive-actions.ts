import { RECENT_SIGN_IN_TTL } from './constants.js'
import type { DEFAULT_LIMITS } from './rate-limit.js'

// The sensitive-action table: every write an account can make through the
// package — each Better Auth route the auth instance mounts, and each public
// mutation and action `backend.ts` deploys — with the three things it takes:
// how recent a sign-in, whether an administrator impersonating the account
// may make it, and the limits it spends.
//
// The routes' rows are enforced where every auth request passes, the
// package's one before-hook (auth/guards.ts): a route off the table
// refuses an impersonated session, and takes nothing else. The functions'
// rows are kept by the functions themselves, through the policy each one
// declares (core/packaged.ts); the probe suite calls every one of them as
// each kind of caller and holds it to its row, its limits included. A
// feature that adds a write adds its row here: test/unit/sensitive-actions.test.ts
// fails on a route or a public write without one, and on a write anyone may
// call that has neither its limits nor the reason it needs none.

/** A limit the package defines, by its name in `DEFAULT_LIMITS`. */
type LimitName = keyof typeof DEFAULT_LIMITS

/** Where a limit's bucket is keyed, one per kind of key. */
export interface SensitiveLimit {
  /**
   * Per signed-in caller, by user id: opening more sessions does not multiply
   * it. `write` is the shared limit every `user` and `member` write of the
   * package spends, unless it opts out (`limit: false` in core/packaged.ts).
   * `billingSync` is billing's, for a person's own call at the provider. A
   * list names each limit the caller spends, in the order they are spent. On
   * a write anyone may call, a signed-in caller's: a signed-out one spends
   * `address` or `client`.
   */
  caller?: LimitName | readonly LimitName[]
  /** Per address the request names, by a digest of it. */
  address?: LimitName
  /** Per client network address, by an HMAC of it under the auth secret. */
  client?: LimitName
  /** Per billing entity (the workspace, or the account with `billTo: 'user'`); an API key's writes, always per workspace. */
  entity?: string
  /** One ceiling for the whole deployment, spent after every keyed bucket allowed the request. */
  global?: LimitName
}

/** One row: what a write takes. */
export interface SensitiveAction {
  /**
   * How recent a sign-in it takes, in milliseconds since the person signed in
   * to the session (`RECENT_SIGN_IN_TTL`, ten minutes, on every row of the
   * package's); `null` for none. An older sign-in is refused as
   * `reauthentication_required`. An impersonated session never passes, since
   * no sign-in of the person's own stands behind it: `forbidden`, reason
   * `impersonating`.
   */
  recentSignIn: number | null
  /** A session an administrator opened by impersonating the account: `'refused'` as `forbidden`, reason `impersonating`. */
  impersonation: 'allowed' | 'refused'
  /** The limits it spends, each keyed as its field says; `null` for none. */
  limit: SensitiveLimit | null
}

/** A write that needs a recent sign-in and no administrator acting as the account. */
const STEP_UP = { recentSignIn: RECENT_SIGN_IN_TTL, impersonation: 'refused', limit: null } as const satisfies SensitiveAction
/** An administrator's write: a recent sign-in, in person, under the per-caller `admin` limit. */
const ADMIN_STEP_UP = { ...STEP_UP, limit: { caller: 'admin' } } as const satisfies SensitiveAction
/** A write of the account's own, refused to an administrator acting as it, with no limit. */
const OWN = { recentSignIn: null, impersonation: 'refused', limit: null } as const satisfies SensitiveAction
/** The shared limit a packaged `user` or `member` write spends, per account. */
const WRITE = { caller: 'write' } as const satisfies SensitiveLimit
/** A manager's billing call that reaches the live provider: `write` per caller, and `billingSync` per billing entity. */
const BILLING_SYNC = { caller: 'write', entity: 'billingSync' } as const satisfies SensitiveLimit
/** A person's own billing call at the provider (a gift, a sync): `write` and `billingSync`, both per caller. */
const CALLER_SYNC = { caller: ['write', 'billingSync'] } as const satisfies SensitiveLimit
/** Anything a visit may do: a read, or the support work an impersonation is for. */
const VISIT = { recentSignIn: null, impersonation: 'allowed', limit: null } as const satisfies SensitiveAction

/** The limits of a route that sends a code to an address. */
const SENDS_CODE = { address: 'emailOtp', client: 'emailOtpClient', global: 'emailOtpGlobal' } as const satisfies SensitiveLimit
/** The limit of a route that checks a code sent to an address. */
const CHECKS_CODE = { address: 'emailOtpAttempt' } as const satisfies SensitiveLimit
/** The limits of a route anyone may try a secret on: per client, then the deployment, never per address, so nobody can lock a person out. */
const SIGNS_IN = { client: 'passkeySignIn', global: 'passkeySignInGlobal' } as const satisfies SensitiveLimit

/** The rows, by key; `SENSITIVE_ACTIONS` publishes them. */
const ROWS = {
  // ── Signing in, codes and passkeys (no session needed) ─────────────────
  '/email-otp/send-verification-otp': { ...OWN, limit: SENDS_CODE },
  '/sign-in/email-otp': { ...OWN, limit: CHECKS_CODE },
  '/email-otp/verify-email': { ...OWN, limit: CHECKS_CODE },
  '/passkey/generate-authenticate-options': { ...OWN, limit: SIGNS_IN },
  '/passkey/verify-authentication': OWN,
  // A passkey-only account's way back in: a 100-bit code, bounded like the
  // passkey challenge (per client, then the deployment), never per address,
  // so nobody can lock a person out of their own recovery.
  '/sign-in/recovery-code': { ...OWN, limit: SIGNS_IN },
  // Passwords: off unless the app turns them on (the request guard refuses
  // the code routes while they are).
  '/email-otp/request-password-reset': { ...OWN, limit: SENDS_CODE },
  '/forget-password/email-otp': { ...OWN, limit: SENDS_CODE },
  '/email-otp/reset-password': { ...OWN, limit: CHECKS_CODE },
  '/sign-in/email': { ...OWN, limit: SIGNS_IN },
  '/sign-up/email': { ...OWN, limit: SIGNS_IN },
  '/request-password-reset': { ...OWN, limit: SIGNS_IN },
  '/reset-password': { ...OWN, limit: SIGNS_IN },
  '/change-password': { ...STEP_UP, limit: { caller: 'emailOtpAttempt' } },
  // Not on HTTP: only an app's own server code calls it.
  '/verify-password': OWN,
  // Off: every proof of a mailbox here is a code.
  '/email-otp/check-verification-otp': OWN,
  '/send-verification-email': OWN,
  '/change-email': OWN,
  // Social sign-in: the package offers none.
  '/sign-in/social': OWN,
  '/callback/:id': OWN,
  '/link-social': STEP_UP,
  '/unlink-account': STEP_UP,
  '/get-access-token': OWN,
  '/refresh-token': OWN,

  // ── The session ────────────────────────────────────────────────────────
  '/get-session': VISIT,
  // Better Auth's own list holds every session to its `freshAge`, the
  // package's window: `backend:listSessions` lists them at any age.
  '/list-sessions': STEP_UP,
  '/list-accounts': VISIT,
  '/update-session': OWN,
  '/sign-out': VISIT,
  // Signing devices out is the account's defence, so it never waits on a
  // sign-in: a person who fears for the account signs the others out first.
  '/revoke-session': OWN,
  '/revoke-sessions': OWN,
  '/revoke-other-sessions': OWN,
  '/convex/token': VISIT,
  '/convex/jwks': VISIT,
  '/convex/.well-known/openid-configuration': VISIT,
  '/ok': VISIT,
  '/error': VISIT,

  // ── The account ────────────────────────────────────────────────────────
  // The profile's name and image (the request guard holds a visit to those two).
  '/update-user': VISIT,
  // The new address's code is the proof of it, and the current address's
  // code (asked before the change starts) the proof of the person.
  '/email-otp/request-email-change': { ...OWN, limit: { caller: 'emailChange', address: 'emailOtpAttempt', global: 'emailOtpGlobal' } },
  '/email-otp/change-email': { ...OWN, limit: CHECKS_CODE },
  // Deleting the account: immediate after a recent sign-in, with the
  // account's address typed to confirm (the request guard checks both).
  '/delete-user': { ...STEP_UP, limit: { caller: 'accountDelete' } },
  // Off: the address is typed to confirm, never a link that is emailed.
  '/delete-user/callback': OWN,
  '/passkey/list-user-passkeys': VISIT,
  // A passkey signs in on its own: saving or removing one asks for a recent sign-in.
  '/passkey/generate-register-options': STEP_UP,
  '/passkey/verify-registration': STEP_UP,
  '/passkey/delete-passkey': STEP_UP,
  '/passkey/update-passkey': OWN,
  // Turning sign-in codes off (or on, or a new recovery code) changes how the account is defended.
  '/passkey-only/set': STEP_UP,
  // The authenticator app: turning it on or off, its secret and its backup codes change how the account is defended.
  '/two-factor/enable': STEP_UP,
  '/two-factor/disable': STEP_UP,
  '/two-factor/get-totp-uri': STEP_UP,
  '/two-factor/generate-backup-codes': STEP_UP,
  // The step after a code: the plugin gives a challenge five tries, and locks the account after ten wrong codes.
  '/two-factor/verify-totp': OWN,
  '/two-factor/verify-backup-code': OWN,
  // An emailed second code: off, since the first factor is one already; the routes answer that.
  '/two-factor/send-otp': OWN,
  '/two-factor/verify-otp': OWN,

  // ── Workspaces ─────────────────────────────────────────────────────────
  '/organization/list': VISIT,
  '/organization/get-full-organization': VISIT,
  '/organization/get-organization': VISIT,
  '/organization/get-active-member': VISIT,
  '/organization/get-active-member-role': VISIT,
  '/organization/get-invitation': VISIT,
  '/organization/list-invitations': VISIT,
  '/organization/list-members': VISIT,
  '/organization/list-user-invitations': VISIT,
  '/organization/has-permission': VISIT,
  '/organization/check-slug': VISIT,
  '/organization/set-active': VISIT,
  // A new workspace is a billing entity (the free plan's credits, a provider customer): one member makes a few an hour.
  '/organization/create': { ...VISIT, limit: { caller: 'workspaceCreate' } },
  '/organization/update': VISIT,
  '/organization/cancel-invitation': VISIT,
  '/organization/reject-invitation': VISIT,
  '/organization/accept-invitation': OWN,
  '/organization/leave': OWN,
  // Who may do what in the workspace, ownership included: an invitation
  // names the role the invitee takes, so it asks as a role change does, and
  // so does taking a member out.
  '/organization/invite-member': { ...STEP_UP, limit: { caller: 'invitation', global: 'invitationGlobal' } },
  '/organization/remove-member': STEP_UP,
  '/organization/update-member-role': STEP_UP,
  '/organization/delete': STEP_UP,
  // Off: a workspace's roles are made by the package's own functions, below.
  '/organization/create-role': OWN,
  '/organization/update-role': OWN,
  '/organization/delete-role': OWN,
  '/organization/get-role': VISIT,
  '/organization/list-roles': VISIT,

  // The workspace's invite link lets people in as an invitation does, so making one asks for as much.
  'backend:createInviteLink': { ...STEP_UP, limit: WRITE },
  // Closing it lets nobody new in: a drained bucket, or an old sign-in, never keeps it open.
  'backend:revokeInviteLink': VISIT,
  // Joining is the person's own to do.
  'backend:joinWorkspace': { ...OWN, limit: WRITE },
  'backend:transferWorkspace': { ...STEP_UP, limit: WRITE },

  // A role is what everyone who has it may do: making one or changing what it holds asks as giving one does.
  'backend:createWorkspaceRole': { ...STEP_UP, limit: WRITE },
  'backend:updateWorkspaceRole': { ...STEP_UP, limit: WRITE },
  // One nobody has: nobody loses anything by it.
  'backend:deleteWorkspaceRole': { ...OWN, limit: WRITE },

  // ── Administration ─────────────────────────────────────────────────────
  // Every administrator route spends the per-caller `admin` limit, but the
  // way out of an impersonation and the read-only permission check the
  // console calls on render.
  '/admin/has-permission': VISIT,
  '/admin/stop-impersonating': VISIT,
  '/admin/list-users': { ...OWN, limit: { caller: 'admin' } },
  '/admin/get-user': { ...OWN, limit: { caller: 'admin' } },
  '/admin/list-user-sessions': { ...OWN, limit: { caller: 'admin' } },
  // Signing someone's devices out defends their account: no sign-in to wait on.
  '/admin/revoke-user-session': { ...OWN, limit: { caller: 'admin' } },
  '/admin/revoke-user-sessions': { ...OWN, limit: { caller: 'admin' } },
  '/admin/create-user': ADMIN_STEP_UP,
  '/admin/update-user': ADMIN_STEP_UP,
  '/admin/set-role': ADMIN_STEP_UP,
  '/admin/ban-user': ADMIN_STEP_UP,
  '/admin/unban-user': ADMIN_STEP_UP,
  '/admin/impersonate-user': ADMIN_STEP_UP,
  '/admin/set-user-password': ADMIN_STEP_UP,
  '/admin/remove-user': ADMIN_STEP_UP,
  // Codes back on for a person who lost every passkey and the recovery code.
  '/admin/disable-passkey-only': ADMIN_STEP_UP,

  // ── The package's public writes ─────────────────────────────────────────
  'backend:updateProfile': { ...VISIT, limit: WRITE },
  // An export is the account's own, never an administrator's visit: at most
  // three a day, counted by the component (ACCOUNT_EXPORTS_PER_DAY), and no `write`.
  'backend:exportAccountData': OWN,
  // A person's agreements and choices are theirs: an administrator acting as
  // the account can't agree for it.
  'backend:grantConsent': { ...OWN, limit: WRITE },
  // Withdrawing, and the storage choice that narrows purposes, spend no `write`: a drained bucket never blocks a way out.
  'backend:withdrawConsent': OWN,
  // Allowing storage spends one; declining it all is a way out and spends none.
  'backend:chooseStorage': { ...OWN, limit: WRITE },
  // Finishing the first run, and dismissing the checklist, are the account's own.
  'backend:completeOnboarding': { ...OWN, limit: WRITE },
  'backend:dismissActivation': { ...OWN, limit: WRITE },
  // How a person found the app is theirs to say: an administrator acting as the account can't answer for it.
  'backend:recordSource': { ...OWN, limit: WRITE },
  // The link's token needs no sign-in, and a visit may use it; the call without a token is the account's own, which the function refuses to a visit.
  'backend:cancelAccountDeletion': VISIT,
  // Signing a device out is the account's defence: it spends no `write` (core/packaged.ts, `limit: false`).
  'backend:revokeSession': OWN,
  // Reading what the app told a person is theirs: an administrator acting as the account marks nothing read.
  'backend:markNotificationsRead': { ...OWN, limit: WRITE },
  // A person's channels and the devices they allowed web push on are their own: an administrator acting as the account changes none.
  // Spends `write` turning a channel on; turning one off is a way out and spends nothing.
  'backend:setNotificationChannel': { ...OWN, limit: WRITE },
  'backend:subscribePush': { ...OWN, limit: WRITE },
  'backend:unsubscribePush': OWN,
  // Billing's reads spend `write` per caller. A sync, which any member may run, spends `billingSync` per caller too,
  // and an invoice read at the provider per billing entity; the orders and the usage are the backend's own records.
  'backend:syncEntitlements': { ...VISIT, limit: CALLER_SYNC },
  'backend:listOrders': { ...VISIT, limit: WRITE },
  'backend:getInvoiceUrl': { ...VISIT, limit: BILLING_SYNC },
  'backend:listUsageEvents': { ...VISIT, limit: WRITE },
  // The whole business's numbers, for an administrator in person: a visit to someone's account reads none.
  'backend:getAdminRevenue': OWN,
  'backend:createCheckout': { ...OWN, limit: BILLING_SYNC },
  'backend:createGiftCheckout': { ...OWN, limit: CALLER_SYNC },
  'backend:createPortal': { ...OWN, limit: BILLING_SYNC },
  'backend:claimGift': { ...OWN, limit: CALLER_SYNC },
  // The purchaser's side of a gift: its notice, its address and its date are their own to change, and a cancel moves money back.
  'backend:resendGift': { ...OWN, limit: WRITE },
  'backend:changeGiftRecipient': { ...OWN, limit: CALLER_SYNC },
  'backend:rescheduleGift': { ...OWN, limit: CALLER_SYNC },
  'backend:cancelGift': { ...STEP_UP, limit: CALLER_SYNC },
  'backend:changePlan': { ...OWN, limit: BILLING_SYNC },
  // Cancelling, and the EU withdrawal, are ways out: no `write`, and `billingSync` per caller, so no one else in the
  // entity can drain the bucket that would keep a plan running.
  'backend:cancelSubscription': { ...OWN, limit: { caller: 'billingSync' } },
  // The cancel flow's offer, taken by the entity it was made to, and the EU withdrawal: never behind a recent sign-in, which would stand in a legal right's way.
  'backend:acceptSaveOffer': { ...OWN, limit: BILLING_SYNC },
  'backend:withdraw': { ...OWN, limit: { caller: 'billingSync' } },
  // German law's cancellation button takes no account, and the plan it names only ends with its period: undone in the settings.
  'backend:requestCancellation': { ...VISIT, limit: { address: 'cancellation', global: 'cancellationGlobal' } },
  'backend:uncancelSubscription': { ...OWN, limit: BILLING_SYNC },
  'backend:cancelPlanChange': { ...OWN, limit: BILLING_SYNC },
  'backend:pauseSubscription': { ...OWN, limit: BILLING_SYNC },
  'backend:resumeSubscription': { ...OWN, limit: BILLING_SYNC },
  // An administrator's writes: money back to a customer, and a flag or a kill
  // switch, which changes the app for everyone.
  'backend:refundOrder': STEP_UP,
  'backend:setFlag': STEP_UP,
  // The preference center's choices are the account's own; the links in an
  // email carry a signed token instead of a sign-in, and a visit may follow them.
  // Spends `write` joining a topic; leaving one is a way out and spends nothing.
  'backend:setEmailTopic': { ...OWN, limit: WRITE },
  'backend:unsubscribeAllTopics': OWN,
  'backend:recordTimeZone': { ...OWN, limit: WRITE },
  'backend:unsubscribeByLink': VISIT,
  'backend:confirmEmailTopic': VISIT,
  // A person hides a notice for themself; an administrator publishes, sends
  // and takes one down in person, since it reaches everyone.
  'backend:dismissAnnouncement': { ...OWN, limit: WRITE },
  'backend:publishAnnouncement': STEP_UP,
  'backend:endAnnouncement': STEP_UP,
  'backend:previewAnnouncement': STEP_UP,
  'backend:sendAnnouncement': STEP_UP,
  'backend:cancelAnnouncement': STEP_UP,
  // An administrator lifts the email provider's suppression of an address, in person: mail reaches it again.
  'backend:liftSuppression': STEP_UP,
  // An administrator asks a provider to send a webhook delivery again, in person: it changes state as the first did.
  'backend:replayWebhook': STEP_UP,
  // The contact form takes anyone's message, but none from a visit: it would be words the account never wrote.
  'backend:submitContactMessage': { ...OWN, limit: { caller: 'contact', address: 'contact', global: 'contactGlobal' } },
  // An administrator answers a person by email, in person.
  'backend:replyToInbox': ADMIN_STEP_UP,
  // The mail sent to the provider's test addresses, for a signed-out page: no production deployment answers it, nor one that did not ask for it.
  'backend:getSandboxInbox': VISIT,

  // Reports and appeals. A report is the person's own, under `report` and no `write`; a notice takes no account,
  // and one without an address, which only child sexual abuse material may be, spends its browser's `report` and a ceiling of its own, `reportAnonymousGlobal`.
  'backend:reportContent': { ...OWN, limit: { caller: 'report' } },
  'backend:sendNotice': { ...VISIT, limit: { address: 'report', global: 'reportGlobal' } },
  // The emailed link is the authorization: one appeal of one decision.
  'backend:appealDecision': VISIT,
  // An administrator's decision over someone's content or account, in person.
  'backend:decideReport': STEP_UP,
  'backend:decideAppeal': STEP_UP,
  'backend:flagCrime': STEP_UP,

  // Who may sign up: the phase, the invitations and the waitlist are an administrator's, in person.
  'backend:checkInvite': { ...VISIT, limit: { caller: 'inviteCheck', client: 'inviteCheck', global: 'inviteCheckGlobal' } },
  'backend:setAccessPhase': STEP_UP,
  'backend:createInvite': STEP_UP,
  'backend:revokeInvite': STEP_UP,
  // A member's own link for friends: minted in person, never by a visiting administrator.
  'backend:issueMemberTicket': { ...OWN, limit: WRITE },
  'backend:admitEmails': STEP_UP,
  'backend:joinWaitlist': { ...VISIT, limit: { address: 'waitlistJoin', global: 'waitlistJoinGlobal' } },
  // The status link is the authorization: it takes its own entry out, once.
  'backend:leaveWaitlist': VISIT,
  'backend:admitWaitlist': STEP_UP,
  'backend:declineWaitlist': STEP_UP,
  'backend:noteWaitlist': STEP_UP,
  'backend:planWaitlistWave': STEP_UP,
  // A read, and an action only because it asks the email provider how much it may still send.
  'backend:getAdminWaitlistCaps': OWN,

  // A person's uploads and shared rows. Support work may upload and take a link
  // back for them; putting a row on a public link is the person's own.
  'backend:startUpload': { ...VISIT, limit: { caller: ['write', 'upload'] } },
  // The end of an upload the start let through: it spends no `write`.
  'backend:finishUpload': VISIT,
  'backend:enableShareLink': { ...OWN, limit: WRITE },
  // Taking a link back is a way out: it spends no `write`.
  'backend:revokeShareLink': VISIT,

  // Being in a room is the person's own: an administrator acting as them shows up nowhere. A beat comes
  // every few seconds while a room is open, so it spends no `write`.
  'backend:sendHeartbeat': OWN,
  // The session token a heartbeat answered is the authorization: it takes its own tab out.
  'backend:leaveRoom': VISIT,

  // A key opens the workspace to a program: whoever manages it makes one, and widens one, in person.
  'backend:createApiKey': { ...STEP_UP, limit: { caller: 'write', entity: 'apiKeyCreate' } },
  'backend:replaceApiKey': { ...STEP_UP, limit: { caller: 'write', entity: 'apiKeyCreate' } },
  'backend:updateApiKey': { ...STEP_UP, limit: WRITE },
  // Turning a key off is how a leak is stopped: it waits for no sign-in and spends no `write`.
  'backend:revokeApiKey': OWN,

  // Connecting an AI assistant hands an app the person's access, so it takes a recent sign-in. Reading the
  // request fetches an address the app named, under a limit of its own. Refusing one and disconnecting one are ways out.
  'backend:reviewConnection': { ...OWN, limit: { caller: 'agentRequest' } },
  'backend:approveConnection': { ...STEP_UP, limit: WRITE },
  'backend:declineConnection': OWN,
  'backend:disconnectApp': OWN,

  // An address gets the workspace's data: whoever manages the webhooks says where it goes, in person.
  'backend:addWebhookEndpoint': { ...STEP_UP, limit: WRITE },
  'backend:updateWebhookEndpoint': { ...STEP_UP, limit: WRITE },
  'backend:replaceWebhookSecret': { ...STEP_UP, limit: WRITE },
  // Turning one off, or removing it, is how a leak is stopped: it waits for no sign-in. Off spends no `write` either; on does.
  'backend:setWebhookPaused': { ...OWN, limit: WRITE },
  'backend:removeWebhookEndpoint': OWN,
  // Each of these only sends to an address somebody approved already.
  'backend:testWebhookEndpoint': { ...OWN, limit: WRITE },
  'backend:replayWebhookDelivery': { ...OWN, limit: WRITE },
  'backend:replayWebhookFailures': { ...OWN, limit: WRITE },

  // A person's referrals are theirs. `ensureReferralCode` writes the code the first time it is asked for.
  'backend:ensureReferralCode': { ...OWN, limit: WRITE },
  'backend:claimReferral': { ...OWN, limit: WRITE },
  // Spends `write` turning sharing on; turning it off is a way out and spends nothing.
  'backend:setReferralSharing': { ...OWN, limit: WRITE },
  'backend:resolveReferral': STEP_UP,
} as const satisfies Record<string, SensitiveAction>

/**
 * The table, by Better Auth route (its path under the auth base path) or by
 * packaged function (`backend:<name>`, as `backend.ts` deploys it). Reads appear
 * where their impersonation rule or limit says something: an impersonated
 * session may use only the routes whose row allows it.
 */
export const SENSITIVE_ACTIONS: Readonly<Record<string, SensitiveAction>> = ROWS

/** The row of an auth route, by its path; `undefined` for a route off the table. */
export function sensitiveRoute(path: string): SensitiveAction | undefined {
  return path.startsWith('/') && Object.hasOwn(SENSITIVE_ACTIONS, path) ? SENSITIVE_ACTIONS[path] : undefined
}
