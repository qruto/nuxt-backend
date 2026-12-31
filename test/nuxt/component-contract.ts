import type { LabelGroup } from '#hub/labels'

// The component contract: one row per component the module registers from
// its own runtime, saying what a person and an app can rely on. The checks
// that hold each row to the component live beside it:
// - test/nuxt/component-contract.test.ts renders every component in every
//   state its row lists and checks the markup, the roles and the names;
// - test/types/component-contract.test-d.ts checks the typed slot names;
// - test/module/registration.test.ts fails on a registered component that
//   has no row here and is not exempt by name;
// - test/docs/component-contract.test.ts keeps the Components reference
//   page in step with the rows.
// A new component lands with its row. CONTRIBUTING.md ("The component
// contract") says what each column means.

/**
 * The states a row can list. The first six are checked the same way on
 * every component that renders markup of its own:
 * - `ready`: the content, with data;
 * - `loading`: a read in flight: something is `aria-busy`;
 * - `empty`: nothing to show: a polite status says so, or nothing renders;
 * - `error`: a read or an action failed: an `alert` says why;
 * - `pending`: an action in flight: the component is `aria-busy`, and the
 *   button says what it waits for;
 * - `refused`: the caller may not do or see this (signed out, a member who
 *   manages no billing, a role or a feature they lack): no control the
 *   server would refuse.
 * The rest are steps of one component's own flow, each rendered and checked
 * for names and roles like the others.
 */
export type ContractState
  = | 'ready' | 'loading' | 'empty' | 'error' | 'pending' | 'refused'
    | 'request-code' | 'verify-code' | 'passkey-offer' | 'recover' | 'waitlisted' | 'invite-code' | 'age' | 'two-factor' | 'undeliverable' | 'storage'
    | 'accepted' | 'declined' | 'missing' | 'joined' | 'member' | 'closed' | 'answered' | 'confirm-current'
    | 'trialing' | 'past-due' | 'paused' | 'canceling' | 'changing' | 'owned' | 'confirm-cancel'
    | 'yearly' | 'currencies' | 'promotion' | 'lifetime' | 'scheduled' | 'soon'
    | 'uploading' | 'claiming' | 'done' | 'sent'
    | 'workspace' | 'teammates' | 'plan' | 'offered'
    | 'allowed' | 'returned'

/** One component's row. */
export interface ComponentContract {
  /** Its `.vue` file under `src/runtime/`, without the extension. */
  file: string
  /**
   * The `data-*` family its markup carries: `data-<family>` on its root and
   * on every element it renders, the hooks its stylesheet and an app's CSS
   * select. `null` for a component that renders only the app's slots.
   */
  family: string | null
  /** Its label group, which its `labels` prop overrides. `null` when every word it shows is the app's. */
  labels: LabelGroup | null
  /** Why `family` or `labels` is `null`. */
  why?: string
  /** Its slot names, exactly as its `SlotsType` declares them. */
  slots: readonly string[]
  /** Its events, exactly as its typed `emits` object declares them. */
  emits: readonly string[]
  /** Every state it can be in, each rendered by the contract test. */
  states: readonly ContractState[]
  /** What it guarantees to a person using assistive technology: the Accessibility page's row. */
  a11y: string
}

/** Every component of the package's own, by its registered name. */
export const COMPONENT_CONTRACT = {
  AuthForm: {
    file: 'auth/components/AuthForm',
    family: 'auth',
    labels: 'auth',
    slots: ['header', 'choose', 'request-code', 'verify-code', 'passkey-offer', 'recover', 'waitlisted', 'invite-code', 'age', 'two-factor', 'undeliverable', 'error', 'footer'],
    emits: ['signed-in', 'error', 'step-changed'],
    states: ['ready', 'request-code', 'verify-code', 'two-factor', 'passkey-offer', 'recover', 'waitlisted', 'invite-code', 'age', 'undeliverable', 'pending', 'error'],
    a11y: 'Focus moves to the new step\'s first control when the person moved the form on, and stays put on the step it opens on. A busy button keeps focus (`aria-disabled`) and says what it waits for. A refused field is `aria-invalid` and described by the refusal. The "Last used" mark describes its button and adds no stop.\n\nThe sent-code note and the passkey offer are polite statuses, and a failure is an alert. An address the provider stopped delivering to reads as an alert, with the same words for every address, and a button back to the email field. The email field autocompletes as `username webauthn`, where the browser offers saved passkeys, and codes as one-time codes.\n\nThe age question has a visible label and an empty field, and never names the minimum. The agreement line links each required document.',
  },
  ConsentPrompt: {
    file: 'auth/components/account/ConsentPrompt',
    family: 'consent',
    labels: 'consent',
    slots: ['consent', 'footer'],
    emits: ['granted', 'error'],
    states: ['ready', 'age', 'storage', 'pending', 'error'],
    a11y: 'A required consent holds the page in a modal dialog named by its title, which Escape does not close. None of it opens over a legal page, so the documents stay readable. Beside the button, "Sign out" is the way out for a person who will not answer.\n\nEach consent is a checkbox with a visible label that names it, untouched until the person ticks it, and its document is a link beside it. A required one says so in words, and the button stays `aria-disabled` until every required box is ticked. The age field has a visible label and no hint of the minimum. The button keeps focus while the answer is saved (`aria-disabled`) and says so, and a failure is an alert.\n\nThe question about optional storage is a labelled region that does not block the page. Its Allow and Decline are the same kind of button.',
  },
  WaitlistForm: {
    file: 'access/components/WaitlistForm',
    family: 'waitlist',
    labels: 'waitlist',
    slots: ['join', 'verify', 'status'],
    emits: ['joined', 'signed-in', 'left', 'error'],
    states: ['ready', 'verify-code', 'waitlisted', 'pending', 'error'],
    a11y: 'Every field has a visible label, and the launch-news box is unticked until the person ticks it. The sent-code note is a polite status. A refusal is an alert that describes the refused field, which is marked `aria-invalid`. A busy button keeps focus (`aria-disabled`) and says what it waits for, and the wrapper is `aria-busy`.\n\nThe place is a polite status that reads in words, beside a plain statement of how people are admitted. The share link is a labelled read-only field with a copy button. Leaving asks first, in a modal dialog that opens on the button that stays, and focus moves to the form after it. No names and no leaderboards are ever shown.',
  },
  ProfileSettings: {
    file: 'auth/components/account/ProfileSettings',
    family: 'profile',
    labels: 'profile',
    slots: ['identity', 'name', 'email', 'language', 'preferences', 'footer'],
    emits: ['name-saved', 'email-changed', 'error'],
    states: ['ready', 'confirm-current', 'pending', 'error'],
    a11y: 'Every field has a visible label. A refused address or code is `aria-invalid` and described by its hint and the refusal. Focus moves to the code field once the person asked for a code. A busy button keeps focus (`aria-disabled`) and says what it waits for. An outcome is a polite status, and a failure is an alert.',
  },
  SecuritySettings: {
    file: 'auth/components/account/SecuritySettings',
    family: 'security',
    labels: 'security',
    slots: ['passkeys', 'passkey', 'two-factor', 'sessions', 'session', 'alerts', 'danger', 'footer'],
    emits: ['passkey-added', 'passkey-removed', 'two-factor-enabled', 'two-factor-disabled', 'session-revoked', 'sessions-revoked', 'signed-out', 'error'],
    states: ['ready', 'loading', 'pending', 'error'],
    a11y: 'Each row\'s buttons are named after the passkey or the session they act on. The rename field is named and takes focus when the person starts a rename, and Cancel or Escape gives focus back to the row\'s Rename. A busy button keeps focus (`aria-disabled`) and says what it waits for. When the button pressed goes away with its action, focus moves to the outcome or the next button of its section. That happens after a revoked session or a removed passkey, and once no other session is left.\n\nThe loading notes of the passkey and session lists are polite statuses, and their failures are alerts. Setting up an authenticator app moves focus to its code field. Its QR code is an image with a name, beside the same link and key in words. Each sign-in alert is one sentence naming the device and the time, and its sign-out button names the device it signs out.',
  },
  ConnectApp: {
    file: 'auth/components/account/ConnectApp',
    family: 'connect',
    labels: 'connect',
    slots: [],
    emits: ['allowed', 'declined', 'error'],
    states: ['loading', 'ready', 'pending', 'allowed', 'declined', 'returned', 'refused', 'error'],
    a11y: 'The request reads as sentences in the order a person needs them: who asks, whether a site proves the name, the account, the workspace, the permissions, and where the answer goes. A name no site proves says so in words, not in color alone.\n\nThe workspace is a select inside its label. The permissions are checkboxes in a fieldset with a legend, and each is named by what it allows. The answering button keeps focus (`aria-disabled`) and says what it waits for, and the wrapper is `aria-busy`.\n\nOnce answered, focus moves to the outcome, a polite status. A request that is no good, one this app can\'t give and a failure are alerts.',
  },
  ConnectedApps: {
    file: 'auth/components/account/ConnectedApps',
    family: 'connected-apps',
    labels: 'connectedApps',
    slots: [],
    emits: ['disconnected', 'error'],
    states: ['loading', 'empty', 'ready', 'pending', 'error'],
    a11y: 'The address is a named read-only field that selects itself on focus, beside a button that copies it, and a polite status says whether it was copied. Each "Disconnect" is named after the assistant and the workspace it works in, and asks first, in a modal dialog. A busy button keeps focus (`aria-disabled`) and says what it waits for. When the row goes with its button, focus moves to the outcome.\n\nLoading and an empty list are polite statuses, and a failure is an alert.',
  },
  AcceptInvitation: {
    file: 'auth/components/workspaces/AcceptInvitation',
    family: 'invitation',
    labels: 'invitation',
    slots: ['loading', 'ready', 'accepted', 'declined', 'missing', 'error'],
    emits: ['accepted', 'declined', 'error'],
    states: ['loading', 'ready', 'pending', 'accepted', 'declined', 'missing', 'error'],
    a11y: 'Every message is a live region: an outcome is a polite status, and a dead link or a failure is an alert. The wrapper is `aria-busy` while the invitation loads and while an answer is on its way. The answering button says so and keeps focus (`aria-disabled`). Once answered, focus moves to the outcome.',
  },
  JoinWorkspace: {
    file: 'auth/components/workspaces/JoinWorkspace',
    family: 'invitation',
    labels: 'invitation',
    slots: ['loading', 'ready', 'joined', 'member', 'closed', 'error'],
    emits: ['joined', 'error'],
    states: ['loading', 'ready', 'refused', 'pending', 'joined', 'member', 'closed', 'error'],
    a11y: 'One message says where the link leads and what came of joining. It is a polite status, or an alert for a link that lets nobody in. A failure is an alert beside it, and the button that tries again stays. A signed-out person gets one real link, to sign in. The component is `aria-busy` while the link is read and while joining. The busy button says so and keeps focus (`aria-disabled`). Once joined, focus moves to the sentence that says it.',
  },
  ApiKeySettings: {
    file: 'auth/components/workspaces/ApiKeySettings',
    family: 'api-keys',
    labels: 'apiKeys',
    slots: ['header', 'key'],
    emits: ['created', 'updated', 'replaced', 'revoked', 'error'],
    states: ['ready', 'empty', 'pending', 'error', 'refused'],
    a11y: 'The section is named by its heading. Each key\'s buttons are named after the key they act on. The button that opens a form says whether it is expanded. Focus moves to the form\'s first field, and back to the button once the form closes. Escape closes it too.\n\nThe permissions and the choices about the old secret are groups with a legend, and every field has a visible label. A refused field is `aria-invalid` and described by the refusal, which is an alert. A new secret is a named read-only field that takes focus and selects itself, beside a button that copies it. Where the browser refuses to copy, a polite status says how to do it by hand.\n\nTurning a key off asks first, in a modal dialog that opens on the button that changes nothing. A busy button keeps focus (`aria-disabled`) and says what it waits for. An outcome is a polite status and a failure is an alert, and focus moves there when the button pressed went away. It renders nothing at all for a member who may not manage the keys.',
  },
  WebhookSettings: {
    file: 'auth/components/workspaces/WebhookSettings',
    family: 'webhooks',
    labels: 'webhooks',
    slots: ['header', 'webhook'],
    emits: ['added', 'updated', 'replaced', 'removed', 'error'],
    states: ['ready', 'empty', 'pending', 'error', 'refused'],
    a11y: 'The section is named by its heading. Each webhook\'s buttons are named after the webhook they act on. The button that opens a form or the list of what was sent says whether it is expanded. Focus moves to the form\'s first field, and back to the button once the form closes. Escape closes it too.\n\nThe choices about the events and the old secret are groups with a legend, and every field has a visible label. A refused field is `aria-invalid` and described by the refusal, which is an alert. A new secret is a named read-only field that takes focus and selects itself, beside a button that copies it. Where the browser refuses to copy, a polite status says how to do it by hand.\n\nWhat was sent to a webhook is a group named after it. Each delivery\'s buttons are named by its event and its time, and its text scrolls in a frame that the keyboard reaches. A page button that was pressed keeps focus while the page loads.\n\nRemoving a webhook asks first, in a modal dialog that opens on the button that changes nothing. A busy button keeps focus (`aria-disabled`) and says what it waits for. An outcome is a polite status and a failure is an alert, and focus moves there when the button pressed went away. It renders nothing at all for a member who may not manage the webhooks.',
  },
  PricingTable: {
    file: 'billing/components/PricingTable',
    family: 'pricing',
    labels: 'pricing',
    slots: ['header', 'interval', 'currency', 'loading', 'empty', 'soon', 'plan', 'plan-action', 'contact', 'lifetime', 'packs', 'pack', 'portal', 'error', 'footer'],
    emits: ['update:interval', 'checkout-opened', 'plan-changed', 'canceled', 'uncanceled', 'topped-up', 'error'],
    states: ['loading', 'empty', 'soon', 'ready', 'yearly', 'currencies', 'promotion', 'lifetime', 'pending', 'confirm-cancel', 'error', 'refused'],
    a11y: 'The monthly / yearly switch is a fieldset of radios sharing one name under a legend, so the arrow keys move between them and the choice is announced. The currency switch is a select inside its label, with each currency named in the reader\'s language. A promotion is a line of text on each price it applies to: its name, its terms, the regular price after it and its end as a date. It is never a countdown or a struck-through price.\n\nEach plan, each pack and the contact card is a group named by its name. The name also describes the group\'s buttons, so a row of the same words reads apart in any language. A member who manages no billing reads one note instead of buttons. A pack or a plan owned for good says so in words where its button was.\n\nThe current plan\'s "Cancel plan" says whether it is expanded, and opens one group named by its first line. The group says what ends when, and has one button, which cancels. Escape or the same button closes it and keeps focus there. Once the cancellation went through, focus stays on the plan\'s button.\n\nA subscriber\'s switch button says whether it is expanded, and opens one group named by its question. The group says the price it moves to, when the switch happens and how the period settles, with "Confirm switch" and "Not now". Escape or "Not now" closes it and gives focus back to the button. Once the switch went through, focus moves to the card\'s button.\n\nA busy button keeps focus (`aria-disabled`) and says what it waits for, and a status announces it. Loading, empty and "Plans open soon" (billing not launched on the deployment) are polite statuses, and a failure is an alert. The table is `aria-busy` while the plans load or an action runs.',
  },
  BillingCheckoutLink: {
    file: 'billing/components/BillingCheckoutLink',
    family: 'billing',
    labels: null,
    why: 'The link\'s words are the app\'s default slot, which receives `pending`.',
    slots: ['default'],
    emits: ['error'],
    states: ['ready', 'pending', 'refused'],
    a11y: 'A real link, named by your slot. It is `aria-busy` and `aria-disabled` while the checkout is being created, and keeps focus. It renders nothing at all for a caller who manages no billing.',
  },
  BillingPortalLink: {
    file: 'billing/components/BillingPortalLink',
    family: 'billing',
    labels: null,
    why: 'The link\'s words are the app\'s default slot, which receives `pending`.',
    slots: ['default'],
    emits: ['error'],
    states: ['ready', 'pending', 'refused'],
    a11y: 'A real link, named by your slot. It is `aria-busy` and `aria-disabled` while the portal session is being created, and keeps focus. It renders nothing at all for a caller who manages no billing.',
  },
  BillingHistory: {
    file: 'billing/components/BillingHistory',
    family: 'history',
    labels: 'history',
    slots: ['header', 'loading', 'empty', 'order', 'pager', 'error', 'footer'],
    emits: ['invoice-opened', 'error'],
    states: ['loading', 'empty', 'ready', 'pending', 'error'],
    a11y: 'Each charge is a group named by its date and description, which also describe its invoice button. Loading and empty are polite statuses, and a failure is an alert with no empty note beside it. The list is `aria-busy` while a page or an invoice loads.\n\nA busy invoice or pager button keeps focus (`aria-disabled`) and says what it waits for, and a status announces it. Once no page is left in a pager button\'s direction, focus moves to the other one.',
  },
  UsageHistory: {
    file: 'billing/components/UsageHistory',
    family: 'usage',
    labels: 'usage',
    slots: ['header', 'loading', 'empty', 'event', 'pager', 'error', 'footer'],
    emits: [],
    states: ['loading', 'empty', 'ready', 'pending', 'error'],
    a11y: 'Loading and empty are polite statuses, and a failure is an alert with no empty note beside it. The list is `aria-busy` while a page loads. The pager button pressed keeps focus (`aria-disabled`) and says the page loads, and a status announces it. Once no page is left in its direction, focus moves to the other one.',
  },
  AccountData: {
    file: 'auth/components/account/AccountData',
    family: 'account',
    labels: 'account',
    slots: ['export', 'delete', 'error', 'footer'],
    emits: ['exported', 'scheduled', 'kept', 'error'],
    states: ['ready', 'loading', 'pending', 'error', 'refused', 'scheduled'],
    a11y: 'Each section is a region named by its heading. The confirmation field has a visible label naming the address to type, and is described by a hint. When the address typed is not the account\'s, the hint says so and the field is `aria-invalid`. The delete button stays focusable and `aria-disabled` until the address matches, and Enter in the field schedules the deletion as the button does.\n\nOnce a deletion is scheduled, the section says in words when it happens and offers one button that keeps the account. Focus moves to the section then, and again once the account is kept.\n\nA busy button keeps focus (`aria-disabled`) and says what it waits for. Once the file is ready, focus moves to its download link. The outcome is a polite status, and a failure is an alert. An administrator acting as the account reads a note instead of either control.',
  },
  AuditLog: {
    file: 'events/components/AuditLog',
    family: 'audit',
    labels: 'audit',
    slots: ['header', 'loading', 'empty', 'event', 'pager', 'error', 'footer'],
    emits: [],
    states: ['loading', 'empty', 'ready', 'pending', 'error', 'refused'],
    a11y: 'Each event is one sentence with its time as a `<time>`, then what the sentence leaves out. Loading and empty are polite statuses, and a failure is an alert with no empty note beside it. The list is `aria-busy` while a page loads. The pager button pressed keeps focus (`aria-disabled`) and says the page loads, and a status announces it. Once no page is left in its direction, focus moves to the other one.',
  },
  AdminUsers: {
    file: 'auth/components/admin/AdminUsers',
    family: 'admin',
    labels: 'admin',
    slots: ['header', 'loading', 'empty', 'user', 'pager', 'error', 'footer'],
    emits: ['role-changed', 'banned', 'unbanned', 'sessions-revoked', 'impersonated', 'error'],
    states: ['loading', 'empty', 'ready', 'pending', 'error', 'refused'],
    a11y: 'The accounts are a table with a header row. Each row is headed by its account, whose name also names its "View" button. The search is a labelled search field in a `search` landmark. Loading and empty are polite statuses.\n\n"View" opens a native modal dialog named by the account. The dialog takes focus on its close button, keeps it inside, closes on Escape or "Close", and gives focus back to the "View" pressed. Every field in it has a visible label.\n\nA busy button keeps focus (`aria-disabled`) and says what it waits for. An outcome is a polite status, and a failure is an alert. Nothing at all renders for a caller who is no administrator.',
  },
  AdminWorkspaces: {
    file: 'auth/components/admin/AdminWorkspaces',
    family: 'admin',
    labels: 'admin',
    slots: ['header', 'loading', 'empty', 'workspace', 'pager', 'error', 'footer'],
    emits: ['impersonated', 'error'],
    states: ['loading', 'empty', 'ready', 'pending', 'error', 'refused'],
    a11y: 'The workspaces are a table with a header row. Each row is headed by its workspace, whose name also names its "View" button. The search is a labelled search field in a `search` landmark.\n\n"View" opens a native modal dialog named by the workspace, which says it is read-only. The dialog takes focus on its close button, closes on Escape or "Close", and gives focus back. Each member\'s "Impersonate" is named by the member.\n\nA busy button keeps focus (`aria-disabled`) and says what it waits for, and a failure is an alert. Nothing at all renders for a caller who is no administrator.',
  },
  UpgradePrompt: {
    file: 'billing/components/UpgradePrompt',
    family: 'upgrade',
    labels: 'upgrade',
    slots: ['default', 'message', 'action'],
    emits: ['dismissed'],
    states: ['loading', 'ready', 'refused'],
    a11y: 'The sentence is a polite status, so the plans it names are announced as they load, and the prompt is `aria-busy` until they have. The action is a real link, named by the plan it opens, and the one stop the prompt adds. A member who manages no billing reads who to ask instead, with no link.',
  },
  CancelFlow: {
    file: 'billing/components/CancelFlow',
    family: 'cancel-flow',
    labels: 'cancelFlow',
    slots: ['question', 'offer', 'confirm', 'end'],
    emits: ['closed', 'canceled', 'kept', 'error'],
    states: ['ready', 'pending', 'offered', 'done', 'error', 'confirm-cancel'],
    a11y: 'The flow is a region named by its heading. The reasons are a group of radio buttons named by the optional question, and the comment is a field with a visible label. "Cancel my plan" is a button on every step and finishes at once. Where no offer can stand, the question\'s own button says "Cancel my plan" and leads to a confirmation, a group named by the flow\'s heading with "Confirm cancellation" and "Back".\n\nThe offer is a polite status with its real terms and no countdown, and its accept button looks like "Cancel my plan". The end is a status that says when the plan ends, with "Keep my plan". Escape closes the flow except while a step is on its way. A busy button keeps focus (`aria-disabled`) and says what it waits for, and a failure is an alert.',
  },
  WithdrawalButton: {
    file: 'billing/components/WithdrawalButton',
    family: 'withdrawal',
    labels: 'withdrawal',
    slots: [],
    emits: ['withdrawn', 'error'],
    states: ['refused'],
    a11y: 'A real button labelled "Withdraw from contract here", which says what it controls. Its confirm step is a group named by its question, with "Confirm withdrawal" and "Go back", and Escape goes back. The receipt is a status with the date and time. A busy button keeps focus and says what it waits for, and a failure is an alert. Nothing at all renders outside the withdrawal period or for a member who manages no billing.',
  },
  GiftForm: {
    file: 'billing/components/GiftForm',
    family: 'gift',
    labels: 'gift',
    slots: [],
    emits: ['checkout-opened', 'error'],
    states: ['ready', 'loading', 'empty', 'pending', 'error', 'sent'],
    a11y: 'A form named by its heading. What to give, which pack, which plan and for how long are each radios sharing one name under a legend. The recipient, the note and the day are fields inside their labels, and hints describe the note and the day. A refusal is an alert, and the field it names is `aria-invalid` and described by it.\n\nThe send button says the price, or that a visitor signs in first. It keeps focus while the checkout opens (`aria-disabled`) and says what it waits for. The return from a paid checkout is a polite status, and so is having nothing on sale to give.',
  },
  GiftList: {
    file: 'billing/components/GiftList',
    family: 'gift',
    labels: 'gift',
    slots: [],
    emits: [],
    states: ['ready', 'loading', 'empty', 'error'],
    a11y: 'The received and sent gifts are each a section named by its heading. Every gift is an entry with what it is, who it is from or for, its state in words and its date. Each action is a button named by what it does and described by its gift. The recipient and date changes are fields inside their labels. An outcome is a polite status, a failure is an alert, and loading is a busy status.',
  },
  ReferralCard: {
    file: 'billing/components/ReferralCard',
    family: 'referral',
    labels: 'referral',
    slots: [],
    emits: ['copied', 'shared', 'error'],
    states: ['ready', 'loading', 'error', 'refused'],
    a11y: 'A section named by its heading. The link is a read-only field with a visible label, described by the text shared with it, so it can be selected by hand where the clipboard is refused. "Copy link" says when it copied, and "Share" appears only where the browser has a share sheet. The friends it brought are a polite status.\n\nThe choice to add the code to shared pages is a checkbox with a visible label and a note. Loading is a busy polite status, and a failure is an alert. Nothing renders for a signed-out visitor.',
  },
  WorkspaceSettings: {
    file: 'auth/components/workspaces/WorkspaceSettings',
    family: 'settings',
    labels: 'settings',
    slots: ['workspaces', 'workspace', 'create', 'members', 'roles', 'billing', 'credits', 'footer'],
    emits: ['workspace-created', 'workspace-switched', 'member-invited', 'workspace-transferred', 'workspace-left', 'plan-canceled', 'plan-uncanceled', 'plan-resumed', 'change-canceled', 'plan-changed', 'plan-paused', 'topped-up', 'error'],
    states: ['ready', 'loading', 'pending', 'error', 'refused', 'trialing', 'past-due', 'paused', 'canceling', 'changing', 'owned', 'confirm-cancel'],
    a11y: 'Each workspace row is named by its name and slug, which also describe its switch button. The active row is `aria-current`. In the default rows (not a `workspace` slot of yours), it takes focus once the person\'s switch to it is done. The create field has a visible label.\n\nEach member\'s role select, removal and "Make owner" are named with who they are about. Taking someone out, handing the workspace over, leaving it and replacing a working invite link ask first, in a modal dialog named by its question, which gives focus back. The invite link is a labelled read-only field, described by how many joined and until when it works. Copying it is a status, or an alert where the browser refuses.\n\nEach role\'s buttons are named with the role. The form that makes or changes one is named by its heading, has a visible label on the name, and lists what the role may do as checkboxes under a legend. One the person\'s own role lacks is disabled, and its label says why. The form takes focus when it opens and gives it back when it closes.\n\nThe plan\'s state is words (a trial, a failed payment, a pause, a cancellation or a change and its date), never colour alone. "Cancel plan" says whether it is expanded, and opens one group named by its heading. The group says what ends when, and has one button, which cancels. Escape or the same button closes it and keeps focus there.\n\n"Change plan" and "Pause plan" say whether they are expanded, and each opens one group named by its heading. The switch is a select inside its label, then a group named by its question. That group says the price, when the switch happens and how the period settles, with "Confirm switch" and "Not now". The pause says in words what it does, and has its lengths as radios under a legend, with "Confirm pause" and "Not now". Escape closes either and gives focus back to its button.\n\nOnce a cancellation, a switch or a pause went through, focus moves to the plan\'s state. A busy button keeps focus. A status announces what it waits for, the outcome, that the plan or the credits load, and that a purchase is being finished. A failure is an alert.',
  },
  Gate: {
    file: 'shell/components/Gate',
    family: 'quota',
    labels: 'quota',
    slots: ['default', 'fallback', 'loading', 'error'],
    emits: [],
    states: ['loading', 'ready', 'refused', 'error'],
    a11y: 'Renders exactly one slot, so each state is as accessible as what you put in it. While the checks load, the `loading` slot shows, on the server render too, and never the content. When the plan cannot be read, neither the content nor the fallback shows.\n\nWith `quota` and no slot of yours, loading is a busy polite status, and a failed read is an alert. With no room left, a polite status says how many are used of how many and names the plans that allow more. Its one stop is a real link, named by the plan it opens. A member who manages no billing reads who to ask instead.',
  },
  BackendNotices: {
    file: 'shell/components/BackendNotices',
    family: null,
    labels: null,
    why: 'Each notice is its own family and reads its own label group: `impersonation`, `maintenance`, `pastDue`, `deletion`, `credits`, `gift` and `announcement`.',
    slots: ['impersonation', 'maintenance', 'past-due', 'deletion', 'low-credits', 'gift', 'announcement'],
    emits: [],
    states: ['empty', 'ready'],
    a11y: 'One region, empty while no notice applies, with each notice inside it in order of importance. An administrator\'s visit, maintenance and a scheduled deletion are each a complementary region named in words, never by colour alone. Low credits, a gift to claim and an announcement are announced in polite live regions. Each announcement is a group named by its words, with a Dismiss button that names it too.\n\n"Keep my account" keeps focus while the deletion is canceled and says so. "Stop impersonating" keeps focus while the visit ends and says so. A dismissed notice leaves focus where it was, or on the next announcement\'s Dismiss button when its own went away with it. A failure is an alert.',
  },
  AccessDenied: {
    file: 'shell/components/AccessDenied',
    family: 'access',
    labels: 'access',
    slots: ['header', 'default', 'footer'],
    emits: ['signed-out', 'error'],
    states: ['ready', 'pending', 'error'],
    a11y: 'A region named by its heading, which takes focus on the error page when the link that led there went away. The reason and the signed-in account are text, not colour. The switch-account button keeps focus while signing out (`aria-disabled`) and says so. A failed sign-out is an alert.',
  },
  ReauthenticateDialog: {
    file: 'auth/components/ReauthenticateDialog',
    family: 'reauthenticate',
    labels: 'reauthenticate',
    slots: ['choose', 'verify-code', 'two-factor', 'error', 'footer'],
    emits: ['reauthenticated', 'canceled', 'error', 'step-changed'],
    states: ['empty', 'ready', 'verify-code', 'two-factor', 'pending', 'error'],
    a11y: 'A native modal dialog named by its heading. It opens on its first control, keeps focus inside, closes on Escape or "Cancel", and gives focus back to the control that opened it. Nothing renders until a sensitive action asks.\n\nThe code field has a visible label, autocompletes as a one-time code and is described by the sent-code note, a polite status. The authenticator app\'s code field has a visible label too, and is described by the line that says which code to enter. A busy button keeps focus (`aria-disabled`) and says what it waits for. A failure is an alert.',
  },
  ConnectionStatus: {
    file: 'data/components/ConnectionStatus',
    family: 'connection',
    labels: 'connection',
    slots: ['default'],
    emits: [],
    states: ['empty', 'ready'],
    a11y: 'An empty polite live region stays mounted. The words appear in it once a drop has lasted the delay or the browser goes offline, so they are announced. There is nothing to press, because the client reconnects and sends the waiting changes on its own.',
  },
  UploadField: {
    file: 'data/components/UploadField',
    family: 'upload',
    labels: 'upload',
    slots: ['default', 'file', 'error'],
    emits: ['update:modelValue', 'error'],
    states: ['ready', 'uploading', 'claiming', 'done', 'refused', 'error'],
    a11y: 'The field is named by its visible label. The picker is a button that opens the browser\'s own file dialog, so a keyboard needs no drop. While a file uploads, the field is `aria-busy` and shows a labelled progress bar and a Cancel button.\n\nEach step (uploading, checking, done, canceled) is said in a polite status. A refusal or a failure is an alert that describes the input. A failure adds a Try again button, which the alert describes. Once Cancel or Try again goes away, focus moves to the picker\'s button.',
  },
  NotificationInbox: {
    file: 'email/components/NotificationInbox',
    family: 'notifications',
    labels: 'notifications',
    slots: ['notification', 'empty'],
    emits: [],
    states: ['ready', 'loading', 'empty', 'error', 'pending', 'refused'],
    a11y: 'The button\'s accessible name has the unread count in it ("Notifications, 3 unread"). The badge beside it is hidden from assistive technology, so the count is not read twice. The list is a non-modal popover named by its heading. The browser closes it on Escape or a click outside, and returns focus to the button.\n\nAn unread notification says so in a hidden word beside the dot. A notification without a place to go is a button that marks it read. The first page loads in a polite status, an empty inbox says so in one, and a failure is an alert. A signed-out visitor gets nothing to press.',
  },
  ContactForm: {
    file: 'email/components/ContactForm',
    family: 'contact',
    labels: 'contact',
    slots: ['fields', 'sent', 'error'],
    emits: ['sent', 'error'],
    states: ['ready', 'pending', 'sent', 'error', 'refused'],
    a11y: 'Every field has a visible label, and the message is described by a line that gives its length range and count. The honeypot is hidden from people and from assistive technology. The send button stays focused while the message is on its way (`aria-disabled`) and says so.\n\nA persistent polite live region announces the sending and the confirmation. A refusal is an alert that describes the field it names, and says what to do next.',
  },
  AppShell: {
    file: 'shell/components/AppShell',
    family: 'shell',
    labels: 'shell',
    slots: ['brand', 'nav', 'actions', 'default'],
    emits: [],
    states: ['ready', 'loading', 'refused'],
    a11y: 'The first stop is a skip link to the page. The header is the one banner landmark, and the page is the one `main` landmark. The app\'s links sit in a navigation landmark named by the `navigation` label.\n\nThe account menu and the workspace switcher are disclosures on the browser\'s own popover, and the open state is `aria-expanded`. The button names the account or the workspace first and says what it opens. Escape or a click outside closes the panel, and focus returns to the button. A link followed inside it closes it too.\n\nThe current workspace is `aria-current` and says so in words, and a role is a word, never a colour. A switch, a creation and a sign-out are said in a polite status, and a failure in an alert. After a sign-out, focus moves to the sign-in page. A busy button keeps focus (`aria-disabled`).',
  },
  OnboardingFlow: {
    file: 'auth/components/account/OnboardingFlow',
    family: 'onboarding',
    labels: 'onboarding',
    slots: ['profile', 'workspace', 'teammates', 'plan'],
    emits: ['completed', 'step-changed'],
    states: ['ready', 'workspace', 'teammates', 'plan', 'pending', 'done', 'error'],
    a11y: 'The steps are an ordered list named by the `steps` label, with the position in words ("Step 2 of 4") beside it. The current step is `aria-current="step"`, and the done ones are marked in words. When the person moves on, focus moves to the new step\'s section, so a screen reader starts at its heading. After the last step it moves to the sentence that says the flow is done. A polite status says where they are.\n\nEvery field has a visible label, and a refused picture address is `aria-invalid` and described by its hint. A busy button keeps focus (`aria-disabled`) and says what it waits for, and the flow is `aria-busy`. A failure is an alert. Every step can be skipped from the keyboard.',
  },
  ActivationChecklist: {
    file: 'events/components/ActivationChecklist',
    family: 'activation',
    labels: 'activation',
    slots: ['task', 'congratulations'],
    emits: ['dismissed', 'completed'],
    states: ['ready', 'loading', 'empty', 'pending', 'done', 'refused'],
    a11y: 'A region named by its title. The progress is the native `<progress>` named "Progress", with the count in words ("2 of 4 done"). Each task is a list item that says done or to do in words, never by its mark alone. An open task is a link named by its label.\n\nThe Dismiss button keeps focus while it runs (`aria-disabled`) and says so. The congratulation is a polite status in a region that stays mounted, so it is announced, and focus stays in its place once it is dismissed. An administrator\'s view is read-only, and says so in place of the button.',
  },
  HowDidYouHear: {
    file: 'events/components/HowDidYouHear',
    family: 'source',
    labels: 'source',
    slots: ['option'],
    emits: ['answered', 'error'],
    states: ['ready', 'loading', 'pending', 'error', 'done', 'answered', 'refused'],
    a11y: 'A form named by its question. The answers are a radio group in a fieldset, whose legend is the question and whose hint describes each answer. The "Somewhere else" field appears once its answer is picked, with a visible label.\n\nContinue keeps focus while it saves (`aria-disabled`) and says so, and Skip waits with it. A failure is an alert. The loading, the thanks and the note to someone who answered before are a polite status, in a region that stays mounted.',
  },
  AiLabel: {
    file: 'ai/components/AiLabel',
    family: 'ai-label',
    labels: 'ai',
    slots: ['default'],
    emits: [],
    states: ['ready', 'done'],
    a11y: 'Plain text that says the content is AI-generated, never a colour or an icon alone. With a provenance record it is a button that opens its details as a native popover, a dialog named by its heading. The keyboard opens and closes it, and Escape closes it and returns focus to the button. The verify link says where it goes.',
  },
  LegalProcessors: {
    file: 'shell/components/LegalProcessors',
    family: 'legal',
    labels: 'legal',
    slots: [],
    emits: [],
    states: ['ready'],
    a11y: 'A table whose column headers and row headers (each processor\'s name) are `th` cells with their scope, so a screen reader names the column and the processor of every cell. On a narrow screen it scrolls sideways inside its own box. Each agreement is a link that says it is one, described by its processor\'s name, so a column of them reads apart.',
  },
  LegalStorage: {
    file: 'shell/components/LegalStorage',
    family: 'legal',
    labels: 'legal',
    slots: [],
    emits: [],
    states: ['ready'],
    a11y: 'A table whose column headers and row headers (each cookie\'s or key\'s name, as code) are `th` cells with their scope. Whether an item waits for permission is a word in its own column, never a colour.',
  },
  LegalDetail: {
    file: 'shell/components/LegalDetail',
    family: 'legal',
    labels: 'legal',
    slots: [],
    emits: [],
    states: ['ready', 'missing'],
    a11y: 'Inline text inside the sentence it completes. A contact is a link whose name is the address itself, and a link that leaves the site opens in a new tab. An unset detail renders nothing, and in development a marked note names the key.',
  },
  LegalVersion: {
    file: 'shell/components/LegalVersion',
    family: 'legal',
    labels: 'legal',
    slots: [],
    emits: [],
    states: ['ready', 'empty'],
    a11y: 'Inline text inside the sentence it completes. It renders only once the deployment answers, so it never reads a placeholder. In development, a marked note names a kind the backend does not declare.',
  },
  LegalContactPoints: {
    file: 'shell/components/LegalContactPoints',
    family: 'legal',
    labels: 'legal',
    slots: [],
    emits: [],
    states: ['ready', 'empty'],
    a11y: 'A description list whose terms say who each contact is for. The details hold the contact, a link whose name is the address itself. The languages are words in the reader\'s language, never flags. With no contact set it renders nothing.',
  },
  LegalModeration: {
    file: 'shell/components/LegalModeration',
    family: 'legal',
    labels: 'legal',
    slots: [],
    emits: [],
    states: ['ready'],
    a11y: 'Plain sentences, then a table whose column headers and row headers (each tool\'s name) are `th` cells with their scope. How a tool decides is a word in its own column, never a colour.',
  },
} as const satisfies Record<string, ComponentContract>

/** A contracted component's registered name. */
export type ContractedComponent = keyof typeof COMPONENT_CONTRACT

/**
 * Components an app sees that the contract does not cover, by name, each
 * with its reason: the base module's own components, which follow its
 * guarantees.
 */
export const CONTRACT_EXEMPT: Readonly<Record<string, string>> = {
  Authenticated: 'The base module\'s auth-state gate: it renders only your slot.',
  Unauthenticated: 'The base module\'s auth-state gate: it renders only your slot.',
  AuthLoading: 'The base module\'s auth-state gate: it renders only your slot.',
  AuthRefreshing: 'The base module\'s auth-state gate: it renders only your slot.',
  AuthBoundary: 'The base module\'s session-expiry boundary: it renders only your slots.',
  StorageImage: 'The base module\'s `<ConvexImage>` under a neutral name: an `<img>` with the attributes you pass, `alt` included, and your `default` (loading) and `missing` slots; no words of its own.',
}
