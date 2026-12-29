import type { LabelTree } from '../format.js'

/**
 * `<ReferralCard>`, `useReferrals()` and the page a referral link opens.
 * The share text says what both sides get, as endorsement rules ask:
 * the sharer's gain is said where the link is. `{name}` is a discount's or a
 * pack's name in the catalog, `{days}` a trial's length, `{reward}` the
 * sharer's reward in words, `{inviter}` the first name of the person who
 * invited the visitor.
 */
const REFERRAL_LABELS = {
  title: 'Invite friends',
  intro: 'Share your link. When a friend signs up and pays, you both get a reward.',
  // In place of `intro` when only the friend gets a reward.
  introFriend: 'Share your link. When a friend signs up and pays, they get a reward.',
  // In place of `intro` when only the person sharing gets one.
  introSharer: 'Share your link. When a friend signs up and pays, you get a reward.',
  // In place of `intro` when the program gives no reward.
  introNoReward: 'Share your link, and see how many friends join through it.',
  // The share text: a lead, what the friend gets, what the sharer gets.
  shareLead: 'Try this app with my link.',
  friendDiscount: 'You get {name} on your first payment.',
  friendTrial: 'You get {days} days free.',
  shareSharer: 'I earn {reward} when you become a customer.',
  sharerPack: '{name}',
  sharerMonths: '{count} free month | {count} free months',
  // What the sharer reads about their own side.
  yourReward: 'You get {reward} once a friend\'s first payment has cleared its {days}-day refund window.',
  linkLabel: 'Your link',
  copy: 'Copy link',
  copied: 'Copied',
  copyFailed: 'Your browser did not copy the link. Select it above and copy it.',
  share: 'Share',
  claimed: '{count} friend signed up | {count} friends signed up',
  held: '{count} friend is waiting for the refund window | {count} friends are waiting for the refund window',
  rewarded: '{count} friend rewarded | {count} friends rewarded',
  sharePages: 'Show my code on the pages I share',
  sharePagesNote: 'A badge on a shared page links to your invitation link, and says you earn a reward when someone joins.',
  // In place of `sharePagesNote` when the person sharing gets no reward.
  sharePagesNoteNoReward: 'A badge on a shared page links to your invitation link.',
  loading: 'Getting your link…',
  signedOut: 'Sign in to get your link.',
  failed: 'Your link could not be read. Try again.',
  // The page a referral link opens.
  landing: {
    title: 'You\'re invited',
    invitedBy: '{inviter} invited you.',
    invited: 'A friend invited you.',
    youGet: 'Sign up through this link and you get {name} on your first payment.',
    youGetTrial: 'Sign up through this link and you get {days} days free before your first payment.',
    youGetNothing: 'Sign up through this link and they will know it came from them.',
    signUp: 'Sign up to claim',
    claim: 'Claim the invitation',
    claiming: 'Claiming…',
    claimed: 'Done. The invitation is yours.',
    ignored: 'This invitation could not be used, and you can go on without it.',
    own: 'This is your own link.',
    invalid: 'This link no longer works.',
    checking: 'Checking the link…',
    continue: 'Continue',
    closed: 'Signing up takes an invite right now. Once you have an account, come back to this link within a day to claim it.',
    haveInvite: 'I have an invite',
    joinWaitlist: 'Join the waitlist',
    signIn: 'Signed up less than a day ago? Sign in to claim',
  },
} satisfies LabelTree

export default REFERRAL_LABELS
