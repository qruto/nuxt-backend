import type { LabelTree } from '../format.js'

/**
 * `<AccessDenied>`: what a signed-in person reads when a page's `auth` rules
 * refuse them. The message follows the rule they failed (the 403's
 * `data.reason`); `message` covers any other refusal.
 */
const ACCESS_LABELS = {
  title: 'You don\'t have access to this page',
  // An app-wide role or permission the page asks for, or a 403 of the app's own.
  message: 'Your account doesn\'t have the access this page needs. Ask an administrator if you need it.',
  // A page for a workspace's members, opened by someone who is in none.
  messageWorkspace: 'This page is for the members of a workspace. Open one of your workspaces first.',
  // What the person's role in the active workspace doesn't let them do.
  messagePermission: 'Your role in this workspace doesn\'t include this page. Switch to another workspace, or ask its owner for access.',
  messageBanned: 'This account is banned.',
  signedInAs: 'Signed in as {email}.',
  home: 'Go to the home page',
  switchWorkspace: 'Switch workspace',
  switchAccount: 'Sign in with another account',
  switchingAccount: 'Signing out…',
  switchAccountFailed: 'Couldn\'t sign you out. Try again.',
} satisfies LabelTree

export default ACCESS_LABELS
