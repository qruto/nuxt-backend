import type { LabelTree } from '../format.js'

/** `<AcceptInvitation>`, `<JoinWorkspace>` and their pages. */
const INVITATION_LABELS = {
  title: 'Invitation',
  loading: 'Loading invitation…',
  missing: 'This invitation link is invalid or has expired.',
  failed: 'Something went wrong: {message}',
  invited: '{inviter} invited you to join {workspace}.',
  invitedAs: '{inviter} invited you to join {workspace} as {role}.',
  // The workspace roles the package defines; a custom role shows as it is named.
  roles: {
    owner: 'owner',
    admin: 'admin',
    member: 'member',
  },
  accept: 'Accept invitation',
  accepting: 'Joining…',
  decline: 'Decline',
  declining: 'Declining…',
  accepted: 'You joined {workspace}.',
  // The workspace's name, when the invitation did not carry one.
  theWorkspace: 'the workspace',
  declined: 'Invitation declined.',
  // `<JoinWorkspace>`: what a workspace's invite link opens.
  join: {
    signInFirst: 'You\'re invited to join {workspace}. Sign in or create an account first.',
    signIn: 'Continue to sign in',
    ready: 'You\'re invited to join {workspace}.',
    accept: 'Join',
    member: 'You\'re already in {workspace}.',
    open: 'Open the workspace',
    opening: 'Opening…',
    missing: 'This invite link doesn\'t work. Ask whoever sent it for a new one.',
    expired: 'This invite link has expired. Ask whoever sent it for a new one.',
    usedUp: 'Every place on this invite link is taken. Ask whoever sent it for a new one.',
  },
} satisfies LabelTree

export default INVITATION_LABELS
