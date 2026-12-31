import type { LabelTree } from '../format.js'

/** `<ConnectedApps>` and the connected apps page. */
const CONNECTED_APPS_LABELS = {
  title: 'Connected apps',
  add: 'Connect an AI assistant',
  addHint: 'In Claude, ChatGPT, Cursor or another assistant, add a connector (some call it an MCP server) with this address. It brings you back here to choose what it may do.',
  // The accessible name of the address field.
  address: 'Address for your assistant',
  copy: 'Copy address',
  copied: 'Address copied.',
  copyFailed: 'The browser didn\'t allow copying. Select the address and copy it yourself.',
  list: 'Connected now',
  loading: 'Loading connected apps…',
  empty: 'No assistant is connected.',
  unproven: 'unchecked name',
  worksIn: 'Works in {workspace}',
  noPermissions: 'Sees your name and the workspace\'s name only',
  connectedOn: 'Connected {date}',
  lastUsed: 'Last used {date}',
  disconnect: 'Disconnect',
  // The accessible name of the button, which starts with the words it shows.
  disconnectNamed: 'Disconnect {app} from {workspace}',
  disconnecting: 'Disconnecting…',
  disconnectConfirm: 'Disconnect {app}? It loses access to {workspace} at once.',
  disconnected: '{app} is disconnected.',
  confirmAccept: 'Disconnect',
  confirmCancel: 'Cancel',
} satisfies LabelTree

export default CONNECTED_APPS_LABELS
