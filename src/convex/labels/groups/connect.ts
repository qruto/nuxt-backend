import type { LabelTree } from '../format.js'

/** `<ConnectApp>` and the page where a person allows an AI assistant. */
const CONNECT_LABELS = {
  title: 'Connect an assistant',
  loading: 'Checking who is asking…',
  asks: '{app} wants to use this app for you.',
  // The site whose own page names the assistant.
  proven: 'It comes from {host}.',
  // The assistant only registered a name, which proves nothing.
  unproven: 'Nobody has checked this name: any program can call itself that. Go on only if you started this yourself, just now.',
  signedInAs: 'You are signed in as {email}.',
  workspace: 'Workspace it works in',
  onlyWorkspace: 'It will work in {workspace} only.',
  permissions: 'What it may do',
  permissionsHint: 'It never gets more than you may do yourself.',
  noPermissions: 'It will see your name and the name of the workspace, and nothing else.',
  // The assistant asked for permissions the person's role in the workspace does not have.
  withheld: 'It asked for more than your role in {workspace} allows, so that is left out.',
  answersTo: 'Your answer goes to {host}.',
  answersToDevice: 'Your answer goes to a program on this device.',
  allow: 'Allow',
  allowing: 'Connecting…',
  deny: 'Don\'t allow',
  denying: 'Refusing…',
  allowed: '{app} is connected. If nothing else opens, close this page and go back to it.',
  declined: '{app} was not connected.',
  // The link to the page that lists the connected assistants.
  manage: 'See your connected apps',
  // The assistant asked for something this app does not offer: the button takes the refusal back to it.
  returned: '{app} asked for something this app can\'t give it, so nothing was connected.',
  goBack: 'Go back to {app}',
  refused: {
    bad_request: 'This link is not complete. Go back to your assistant and connect it again.',
    unknown_app: 'We couldn\'t check who is asking, so nothing was connected. Go back to your assistant and try again.',
    redirect_mismatch: 'This link would send your answer to an address the assistant never named, so we stopped it.',
    no_workspace: 'You are in no workspace yet, so there is nothing to connect. Create one, then connect your assistant again.',
  },
  failed: 'That didn\'t work. {message}',
} satisfies LabelTree

export default CONNECT_LABELS
