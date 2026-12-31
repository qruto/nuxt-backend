import type { LabelTree } from '../format.js'

/**
 * `<NotificationInbox>`: the words around the list, and the words of every
 * kind of the catalog that notifies, as a `title` and a `body` under the
 * kind's area (`workspace.member_removed.title`). A kind of an app's own
 * has its words under its type without `app.` (`strip_shared.title`).
 * Placeholders: `{actor}` is who did it, `{workspace}` the workspace it
 * happened in, `{amount}` an amount in its currency, and the rest are the
 * kind's own fields (`{role}`, `{balance}`). `{unit}` is what the credits
 * count, as the `credits` group's `unit` names it, in the form `{balance}`
 * takes (so `credits.unit` in app config says coins here too). A billing, gift or pass
 * kind whose words name `{workspace}` has a second set for an app that
 * bills the person (`billTo: 'user'`), where the plan is their own:
 * `titleYours` and `bodyYours`, read in place of `title` and `body`.
 * The component's own keys always hold a capital letter, so they never
 * meet a kind's.
 */
const NOTIFICATIONS_LABELS = {
  // The button's name, and its name with the unread count: spoken, not only shown.
  bellName: 'Notifications',
  bellNameUnread: 'Notifications, {count} unread',
  bellNameUnreadMore: 'Notifications, more than {count} unread',
  // The count on the button when there are more than it shows.
  countMore: '{count}+',
  listName: 'Notifications',
  markAllRead: 'Mark all as read',
  markingRead: 'Marking as read…',
  markRead: 'Mark as read',
  // Visually hidden before an unread notification's words.
  unreadMark: 'Unread',
  emptyInbox: 'You\'re all caught up.',
  loadMore: 'Show older',
  loadingInbox: 'Loading notifications…',
  closeInbox: 'Close',
  // The words for who did it, when no name is known.
  actorSomeone: 'Someone',
  actorAdministrator: 'An administrator',
  actorApp: 'The app',
  actorErased: 'A former member',
  actorKey: 'An API key',
  actorAgent: 'An AI assistant',
  workspaceUnnamed: 'a workspace',
  webhookUnnamed: 'a webhook',
  // A kind with no words of its own: an app's kind nobody wrote labels for.
  fallbackTitle: 'New activity',
  // A notification by email: its button, and the line under it.
  emailOpen: 'Open',
  emailNote: 'You can choose which notifications reach you by email on your profile.',
  auth: {
    passkey_added: { title: 'A passkey was added', body: 'If this wasn\'t you, remove it in your security settings.' },
    passkey_removed: { title: 'A passkey was removed', body: 'If this wasn\'t you, review your security settings.' },
    passkey_only_changed: { title: 'Passkey-only sign-in changed', body: 'Review how you sign in in your security settings.' },
    two_factor_changed: { title: 'Your authenticator app was turned on or off', body: 'If this wasn\'t you, review your security settings right away.' },
    email_changed: { title: 'Your email address changed', body: 'If this wasn\'t you, review your security settings right away.' },
    new_device: { title: 'New sign-in to your account', body: 'A new device signed in. If this wasn\'t you, sign it out in your security settings.' },
  },
  agent: {
    connected: { title: '{app} can now act for you', body: 'You connected it to {workspace}. If this wasn\'t you, disconnect it under Connected apps in your security settings.' },
    token_reused: { title: '{app} was disconnected', body: 'A copy of its access may be in other hands, so it was cut off. Connect it again if you still use it.' },
  },
  workspace: {
    invitation_accepted: { title: '{actor} joined {workspace}', body: 'They accepted your invitation.' },
    member_removed: { title: 'You were removed from {workspace}', body: 'You no longer have access to it.' },
    member_role_changed: { title: 'Your role in {workspace} changed', body: 'You are now {role}.' },
    transferred: { title: 'You own {workspace} now', body: '{actor} handed it over to you, with its plan and credits.' },
  },
  // {label} is the name its workspace gave a key, {labels} several of them.
  api_key: {
    created: { title: 'A new API key in {workspace}', body: '{actor} made the key {label}. If nobody meant to, turn it off in the settings.' },
    replaced: { title: 'An API key in {workspace} has a new secret', body: '{actor} replaced the secret of {label}. If nobody meant to, turn it off in the settings.' },
    revoked: { title: 'An API key in {workspace} was turned off', body: '{actor} turned off {label}. Whatever used it can no longer call the app.' },
    ending: { title: 'An API key in {workspace} is about to end', body: '{label} stops working in {days} days. Replace its secret to keep it working.' },
    maker_left: { title: 'Someone who made API keys left {workspace}', body: 'These keys still work, and that person knows their secrets: {labels}. Replace the secrets to be safe.' },
  },
  // {label} is the name its workspace gave a webhook; an email and a push show `webhookUnnamed` for one with none.
  webhook: {
    added: { title: 'A new webhook in {workspace}', body: '{actor} added {label}. Another system now hears what happens in the workspace. If nobody meant to, turn it off in the settings.' },
    moved: { title: 'A webhook in {workspace} leads somewhere else', body: '{actor} changed the address of {label}. If nobody meant to, turn it off in the settings.' },
    off: { title: 'A webhook in {workspace} turned off', body: 'Nothing goes to {label} any more, because the other system stopped accepting it. Once that system works again, turn the webhook on in the settings.' },
  },
  admin: {
    role_changed: { title: 'Your role changed', body: 'An administrator set your role to {role}.' },
  },
  billing: {
    plan_changed: { title: 'The plan of {workspace} changed', body: '{actor} changed the subscription.', titleYours: 'Your plan changed' },
    subscription_created: { title: 'A subscription started', body: 'The plan of {workspace} is active.', bodyYours: 'Your plan is active.' },
    subscription_canceled: { title: 'A subscription was canceled', body: 'It stays active until the end of the period.' },
    subscription_revoked: { title: 'A subscription ended', body: 'The plan of {workspace} is no longer active.', bodyYours: 'Your plan is no longer active.' },
    extra_subscription_ended: { title: 'A second plan was canceled', body: '{workspace} already has a paid plan. Anything paid for the second one is refunded in full.', bodyYours: 'You already have a paid plan. Anything you paid for the second one is refunded in full.' },
    subscription_past_due: { title: 'A payment failed', body: 'Update the payment method of {workspace} to keep its plan.', bodyYours: 'Update your payment method to keep your plan.' },
    order_paid: { title: 'Payment received', body: 'An order of {amount} was paid.' },
    order_refunded: { title: 'An order was refunded', body: '{amount} was refunded.' },
    order_disputed: { title: 'A payment is in dispute', body: 'A bank is checking a payment of {amount}. Any credits it gave are taken back for now.' },
    dispute_won: { title: 'A disputed payment stands', body: 'The bank confirmed a payment of {amount}. Any credits it gave are back.' },
    dispute_lost: { title: 'A disputed payment was returned', body: 'The bank returned {amount}. Any credits that payment gave stay off the balance.' },
    credits_low: { title: 'Running low on {unit}', body: '{workspace} has {balance} {unit} left.', bodyYours: 'You have {balance} {unit} left.' },
    credits_exhausted: { title: 'Out of {unit}', body: 'Top up {workspace} to keep going.', bodyYours: 'Top up to keep going.' },
    save_offer_accepted: { title: 'The plan of {workspace} was kept', body: '{actor} took an offer instead of canceling.', titleYours: 'Your plan was kept' },
    contract_withdrawn: { title: 'A purchase was withdrawn', body: '{actor} withdrew from the plan of {workspace}.', bodyYours: '{actor} withdrew from your plan.' },
    trial_pass_started: { title: 'Your trial started', body: '{workspace} has the full plan for the trial, with no card.', bodyYours: 'You have the full plan for the trial, with no card.' },
  },
  gift: {
    purchased: { title: 'A gift was bought', body: 'Its recipient was told.' },
    claimed: { title: 'A gift was claimed', body: 'It went to {workspace}.', bodyYours: 'It went to your account.' },
    pass_started: { title: 'A plan pass started', body: '{workspace} has the gifted plan, with no card and no renewal.', bodyYours: 'You have the gifted plan, with no card and no renewal.' },
    pass_ending: { title: 'A plan pass ends in a week', body: 'Choose the plan for {workspace} to keep it.', bodyYours: 'Choose the plan to keep it.' },
    pass_ended: { title: 'A plan pass ended', body: 'The gifted plan of {workspace} is over.', bodyYours: 'Your gifted plan is over.' },
    refunded: { title: 'A gift was refunded', body: 'It was refunded before anyone claimed it.' },
  },
  referral: {
    claimed: { title: 'Someone signed up with your link', body: 'Your reward follows once their hold passes.' },
    rewarded: { title: 'A referral was rewarded', body: 'Your reward was granted.' },
  },
  email: {
    bounced: { title: 'An email to you bounced', body: 'Check that your address is right and still open.' },
  },
} satisfies LabelTree

export default NOTIFICATIONS_LABELS
