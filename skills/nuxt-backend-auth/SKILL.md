---
name: nuxt-backend-auth
description: Sign-in, sessions and access control in a Nuxt app on nuxt-backend. Passwordless sign-in with email codes and passkeys, the packaged sign-in, profile and security pages, protecting pages, the current user, roles, guarded Convex functions (the user, member and admin builders), Nitro routes that call Convex as the user, workspaces with members and invitations, the admin console and impersonation, the activity trail (audit log), and bot protection (BotID, Turnstile, verifyHuman). Use when adding or changing sign-in or sign-out, guarding a page, component or function, reading the user or the active workspace, building workspace, member and invitation flows, administering accounts, letting users connect AI assistants over MCP, recording or showing activity, or keeping bots off sign-in and public forms. Read the nuxt-backend core skill first.
---

# nuxt-backend: auth and workspaces

Sign-in is passwordless: email codes and passkeys, and an authenticator app after a code for an
account that turns one on. Every user gets a personal workspace on first sign-in, so a session
always has an active one. The `nuxt-backend` core skill
holds the rules every change follows; this one covers who the caller is and what they may do.

## Sign-in and pages

- `useAuth()` only reads the session (`user`, `isAdmin`, `role`, `hasRole()`, `isSignedIn`,
  `isAuthenticated` for signed-in reads, `impersonating`) and signs out; `<AuthForm>` signs in with passkeys and email codes. `definePageMeta({ auth: true })`
  protects a page: the one page guard, no named middleware.
- `definePageMeta({ auth: { role: 'editor' } })` opens a page only to an app-wide role of yours
  (also `workspace: true` or a workspace role like `['owner', 'admin']`, and `feature: 'key'`;
  every one must pass; `hidden: true` answers 404 instead). A page for administrators is
  `auth: { admin: true, hidden: true }`, and a component asks `useAuth().isAdmin`: both follow
  the `admin` key's `adminRoles` and `adminUserIds`, as `/admin` does, which a check for the
  role `admin` misses. A signed-in person who fails gets a fatal 403 with
  `data.reason` (`role`, `workspace`, `feature`, `banned`), which the module's error page shows with `<AccessDenied>`; an app's own
  `error.vue` renders `<AccessDenied :error="error" />` for it. While the backend doesn't answer, a
  guarded page gives a fatal 503 (a hidden one its 404): the module's error page offers to try again,
  and an app's own `error.vue` needs a button that calls `reloadNuxtApp({ force: true })`. A key that
  is no rule refuses the page. All of these only decide what is shown: the builder of the function the page calls
  (`user`, `member`, `admin`) is what protects the data.
- The module mounts every page: `/login`, `/pricing`, `/settings`, `/profile`, `/security`,
  `/accept-invitation`, `/admin` (administrators only; anyone else, signed in or not, gets a
  404) and the rest of https://nuxt-backend.dev/docs/build/ui#the-pages-you-have. Under `backend.pages` in
  `nuxt.config`, a path moves a page (`pages: { pricing: '/plans' }`) and `false` turns it off.
  An app page at a page's path replaces it. Private pages carry a `noindex` robots meta tag.
- A tool of your own for the admin console is a page under `app/pages/admin/` with
  `definePageMeta({ auth: { admin: true, hidden: true }, adminTab: { label, icon, order } })`: it
  becomes a tab at its own address. Build every function it calls with `admin`
  (https://nuxt-backend.dev/docs/build/auth/admin#add-your-own-admin-tabs).
- After sign-in, `/login` returns to `?redirect=` when it names a page of this site, else to
  `backend.redirects.afterSignIn` (`/`); on a page of your own, use
  `resolveAuthRedirect(route.query.redirect, fallback)`.
- When a session ends on a guarded page, the module sends the person to sign in; a
  `backend:session-ended` hook can change `to` or call `preventDefault()`.
- `<AuthForm>` offers saved passkeys in the email field's autofill and marks the way this
  browser last signed in "Last used". A page of your own gets both from
  `useLoginFlow({ autofill: true, preferLastMethod: true })` and its `lastMethod` (`'passkey'` or
  `'email-otp'`), and its email field must keep `autocomplete="username webauthn"`:
  https://nuxt-backend.dev/docs/build/auth/sign-in#passkey-autofill.
- Custom sign-in page: https://nuxt-backend.dev/docs/build/auth/sign-in/custom-page.

## Composables

- `useWorkspace` and `usePasskeys` actions resolve with their data (`create` with the workspace)
  and reject on a refusal, keeping it in `error` as `{ code, data, message }`. Never wrap one in `unwrapAuth()`: that is
  for a raw `client.…` call only.
- `useLoginFlow` and `useEmailChange` are step machines that never reject: read `isPending`,
  `error` and `retryAfter`.
- A banned account's sign-in is `forbidden` with reason `banned`.
- `useSessions()` lists the account's signed-in devices and revokes one by id.
- `useTwoFactor()` turns the authenticator app on (`start`, then `confirm` with its first code),
  off, and makes new backup codes; wrap each in `withReauthentication`. A code sign-in of such an
  account rejects with `forbidden`, reason `two_factor_required`, and `verifyTwoFactor` finishes it;
  `useLoginFlow` moves to its `two-factor` step by itself. A passkey sign-in asks for no second step.
  Signing out another device, a ban, or turning the app off or on ends every trusted device's 30 days.

## Functions

`backend/backend.ts` exports pre-authorized builders from `defineBackend`
(`export const { user, member, admin } = backend.functions`). Use them instead of the bare
`query` and `mutation` for anything user-scoped. Each takes `{ args, returns, handler }`,
`returns` required (`v.null()` when nothing comes back):

- `user.query(...)` gets `ctx.user`;
- `member.mutation(...)` adds `ctx.workspace`; `permission: 'strips:publish'` asks for one its role holds;
- `admin.*` requires an administrator, in person, and its mutations and actions a recent sign-in;
- beside `args`: `feature: 'reports'` (a plan's feature, `feature_required` otherwise),
  `sensitive: true` (refuses an administrator's visit), `recentSignIn: true` and `limit`.

A function that needs a recent sign-in is called through
`useReauthentication().withReauthentication(() => …)`. `<AppShell>` includes the dialog that asks;
a page outside it renders `<ReauthenticateDialog />` once itself:
https://nuxt-backend.dev/docs/build/auth/access/step-up.

In a function, `ctx.user.id` and `ctx.workspace.id` come from the session. Never take either as an
argument, and check that a row belongs to `ctx.workspace.id` before you return or change it.

In Nitro, `backendAuth(event)` runs Convex calls as the signed-in user.

## Workspaces

- `useWorkspace()` is the whole client side, one live read: the workspaces with the person's `role`
  and `permissions` in each, the active one (`current`), its `members` (`name`, `email`, `role`) and
  `invitations`, `receivedInvitations`, and `create`, `update`, `setActive`, `transfer` (a new
  owner), `leave`, `remove`, `invite`. `<WorkspaceSettings>` renders them, the `members` and `roles` sections included.
- The active workspace rides on the session token, so switching re-runs every workspace-scoped
  query against the new tenant, and billing follows it.
- What a person may do there is a permission, never the name of a role. Declare the app's in
  `defineBackend({ permissions: { 'strips:publish': 'Publish strips' } })`: admins and owners have it, or
  everyone with `{ label, role: 'member' }`. Ask with `permission:` on `member`, `auth: { permission }` on a page,
  `<Gate permission>` and `usePermissions().can()`. The package's own are `billing:manage`, `members:manage`,
  `roles:manage`, `api-keys:manage`, `webhooks:manage`, `workspace:manage`, `workspace:activity` and the
  owner's `workspace:transfer`.
- Owners and admins make roles from those permissions at `/settings`, or with `useWorkspaceRoles()`; nobody
  gives more than their own role holds: https://nuxt-backend.dev/docs/build/auth/access/roles.
- An invitation by email lands on `/accept-invitation` (`<AcceptInvitation>`). One link for a whole
  team is `useWorkspaceInviteLink()`; it opens `/join` (`<JoinWorkspace>`).
- `auth.workspaces` sets the rules: `canCreate` (who may make a workspace, on which plan),
  `canInvite` (by email and by link, `via` says which), `invitationExpiresIn`, `inviteLink`.
- `backend.workspaces.get`, `members`, `role` and `list` read them in functions and check nobody.
  A workspace has no metadata field: keep your own in a table keyed by the workspace's id.

## AI assistants of the app's users

- `agents: {}` in `defineBackend` lets people connect Claude, ChatGPT, Cursor and other MCP
  clients at `https://<app>/mcp`. The module mounts that address, the consent page `/connect` and
  the list `/connected-apps`; never write an MCP or OAuth route of your own beside them.
- Name what an assistant may be allowed under `permissions`
  (`{ 'strips:read': 'See your strips' }`): a resource and an action, with the text a person reads
  beside a checkbox. `agents.instructions` tells the assistant's model what the app is.
- Its tools are the endpoints of `backend/v1.ts` that have `tool: true` (nuxt-backend-data, "An API for
  other programs"), named by method and path: `GET /strips/{id}` is `getStripsById`. No `apiKeys` needed.
- An assistant holds what its person ticked, cut to what their role in the workspace holds now, a role
  the workspace made included. In a handler `ctx.caller.kind` is `'agent'`, `ctx.caller.userId` the person.
- `useConnectedApps()` (`apps`, `address`, `disconnect(id)`) and `<ConnectedApps>` show and end
  connections, `<ConnectApp>` is the consent page. The app needs a server (`nuxt build`), the
  root of its domain and `SITE_URL`: https://nuxt-backend.dev/docs/build/auth/accounts/assistants.

## Bot protection

- The sign-in code request and sign-up carry a bot check on their own: BotID on Vercel, a
  Turnstile challenge wherever the app has a site key (`NUXT_PUBLIC_BACKEND_CHALLENGE_SITE_KEY`
  for the app, `PROTECTION_CHALLENGE_SECRET_KEY` on the deployment). Never add a widget to
  `<AuthForm>` or send `x-captcha-response` yourself: the package's auth client does it. Only an
  auth client of the app's own (`convex.betterAuth.authClient`) must send it.
- On Vercel the Nuxt server signs a proof into each checked request with
  `PROTECTION_PROOF_SECRET`, and the deployment refuses those routes without it. One value on
  both sides, production's its own (never `.env.local`'s); never derive it. Off Vercel nothing
  signs proofs: never set the proof secret there without the challenge keys.
- A call of your own that skips the Nuxt server (a waitlist, a form, a claim): get a token from
  `useHumanCheck().token('<action>', subject)`, pass it as an argument, and call
  `verifyHuman(ctx, token, { action: '<action>', subject })` from `nuxt-backend/server` first
  thing in an action, then run the write as an internal mutation. A challenge answer verifies in
  an action only; a query or mutation takes proofs, which exist only on Vercel.
- A refusal is `forbidden` with reason `bot_check`. `npx nuxt-backend doctor --only protection`
  checks the secrets: https://nuxt-backend.dev/docs/build/auth/sign-in/bots.

## Caching

Keep `swr`, `isr` and `cache` route rules on public pages (`'/blog/**'`), never `'/**'`. A
signed-in render carries the session's token, and the private pages opt out of caches at their
exact paths only.

## Admin console and impersonation

- `/admin` is the console: accounts (`<AdminUsers>`: search, ban, role, sign devices out,
  impersonate), workspaces read-only (`<AdminWorkspaces>`), all activity, and what is connected.
  `useAdminDirectory({ search, userId, list: 'workspaces' })` is its data, read from
  `api.backend.listAdminUsers`, `getAdminUser`, `listAdminWorkspaces` and `getAdminWorkspace`. They refuse
  (`forbidden`) anyone who is not an administrator now; the composable keeps that in `error`.
- `defineBackend({ admin: { adminRoles, adminUserIds } })` names the administrators, the role
  `admin` by default: everyone named opens `/admin` and passes the `admin` builder. An
  `admin` role left out of `adminRoles` is an ordinary one.
- Role, ban and impersonation take a recent sign-in: wrap them in
  `useReauthentication().withReauthentication`. After `impersonate()`, reload the app.
- An administrator acts inside a workspace only by impersonating a member. A visit lasts thirty
  minutes at most, never of an administrator (reason `admin_target`; `invalid_input` on `userId`
  in `useAdminDirectory().error`), and refuses
  anything sensitive. `useAuth().impersonating` says so. `<AppShell>` shows the visit's notice; a layout of
  your own adds `<BackendNotices />`, and `useAdminDirectory().stopImpersonating()` ends a visit. Refuse visits in your functions with `sensitive: true`.
- The first admin: `npx nuxt-backend doctor --fix` asks for the address (`admin-bootstrap`):
  https://nuxt-backend.dev/docs/build/auth/admin.

## Activity trail

- Sign-ins and sign-outs, passkeys, email and session changes, workspace invitations, joins,
  removals and role changes, and administrator impersonations and role changes are recorded
  already, kept 365 days. `<AuditLog scope="mine">` (also `workspace` for its owners
  and admins, `all` for administrators) and `useAuditLog({ scope })` read them; `/security` and
  `/settings` show them. A scope the caller may not read renders nothing, never an error on the
  page; `useAuditLog` holds `forbidden` in `error`.
- Record your own from a mutation or action with `backend.events.recordBackendEvent(ctx, {
  type: 'app.project_archived', entityId, targetId })`: a type under `app.`,
  ids and flat values only, never an address in `data`. The actor comes from the caller's token.
- The `'event:recorded'` hook of `defineBackend({ hooks })` hears every event, the package's too, in
  an action, once it is recorded and without a retry: https://nuxt-backend.dev/docs/build/auth/admin/audit-log.

## Tasks

<!-- generated:tasks -->
- [Set up auth](https://nuxt-backend.dev/docs/build/auth/setup): Decide who may sign in, run your code when an account is created or deleted, and change how long sessions and invitations last. You can also add Better Auth hooks and move the auth route. Reach for `nuxt-backend/auth`.
- [Build a custom sign-in page](https://nuxt-backend.dev/docs/build/auth/sign-in/custom-page): Replace /login with a page of your own, and keep redirects, passkey autofill and every step working. Restyle `<AuthForm>` through its slots, swap one part, or write all the markup on useLoginFlow. Reach for `useLoginFlow()`.
- [Stop bots](https://nuxt-backend.dev/docs/build/auth/sign-in/bots): Check that a person, not a script, asks for a sign-in code. The check is BotID on Vercel and a Cloudflare Turnstile challenge on any other host, and your own public forms can use it too. Reach for `useHumanCheck()`.
- [Sign users in](https://nuxt-backend.dev/docs/build/auth/sign-in): Sign people in with an email code or a passkey, on the ready-made /login page or one of your own. Read the session with useAuth, and set up passkey autofill, passkey-only accounts and account recovery. Reach for `useLoginFlow()`.
- [Protect pages and routes](https://nuxt-backend.dev/docs/build/auth/access/pages): Open a page only to the right people with definePageMeta({ auth }). Ask for a sign-in, an app-wide role, a permission in the workspace or a plan feature, hide a page behind a 404, and guard server routes.
- [Give roles permissions](https://nuxt-backend.dev/docs/build/auth/access/roles): Say what each person may do in a workspace. Name your app's permissions, ask for one in a function, on a page or on a part of it, and let workspaces make roles of their own.
- [Require a recent sign-in](https://nuxt-backend.dev/docs/build/auth/access/step-up): Ask the person to confirm it's them before a sensitive action. Add recentSignIn to your own functions, show the dialog that asks, and look up every action that asks already. Reach for `useReauthentication()`.
- [Control access](https://nuxt-backend.dev/docs/build/auth/access): Decide who may open a page and who may call a backend function. Covers the user, member and admin builders, every option a function can ask for, app-wide roles, workspace permissions, and where to check each one. Reach for `verifyHuman()` from `nuxt-backend/server`.
- [Export and delete an account](https://nuxt-backend.dev/docs/build/auth/accounts/data): Give people a file of their data, and let them delete their account after a grace period they can cancel. Add your own tables, so both cover them too. Reach for `nuxt-backend/auth`.
- [Record consents](https://nuxt-backend.dev/docs/build/auth/accounts/consents): Record who agreed to which version of your terms, ask again when they change, and add opt-ins of your own. Ask before optional cookies and storage, and refuse sign-ups under a minimum age, with what COPPA and GDPR Art. 8 ask about children.
- [Connect AI assistants](https://nuxt-backend.dev/docs/build/auth/accounts/assistants): Let people use your app from Claude, ChatGPT, Cursor or another assistant over MCP. You say which of your functions are tools. They sign in, pick a workspace, choose what it may do, and can end its access at any time. Reach for `nuxt-backend/auth`.
- [Accounts](https://nuxt-backend.dev/docs/build/auth/accounts): Let people manage their own account at /profile and /security. They change their name, language, email choices and address, and look after their passkeys, signed-in devices, sign-in alerts and authenticator app. Reach for `useEmailChange()`.
- [Share work in workspaces](https://nuxt-backend.dev/docs/build/auth/workspaces): Let people share your app in workspaces. Everyone starts with a personal one, can create more, invite people by email or with a link, hand a workspace to a new owner, and pay for a plan together. Reach for `useWorkspace()`.
- [Record and review activity](https://nuxt-backend.dev/docs/build/auth/admin/audit-log): Keep a year of what happened in your app, from sign-ins and passkeys to members, roles and administrators' visits. Show people their part of it, add events of your own, and react to any event in your code. Reach for `nuxt-backend/events`.
- [Run the admin console](https://nuxt-backend.dev/docs/build/auth/admin): Make yourself an administrator, then use /admin to find accounts, change roles, ban spammers and visit an account to help someone. The console also shows activity, reports, billing and system health, and takes tabs of your own. Reach for `nuxt-backend/auth`.
- [Run a waitlist](https://nuxt-backend.dev/docs/build/growth/launch/waitlist): Collect people who want in before you open. Everyone proves their address with a code, sees their place, and moves up when friends join. You let them in wave by wave.
- [Hand out invites](https://nuxt-backend.dev/docs/build/growth/launch/invites): Let people in before you open to everyone. Give out a code, post a link, invite an address, or give each member a link to share with a few friends.
- [Launch in phases](https://nuxt-backend.dev/docs/build/growth/launch): Open your app step by step: a waitlist while you build, invitations while you test with real people, then sign-up for everyone. You move between them in the admin console, without a deploy.
<!-- /generated:tasks -->

## The API

[references/api.md](references/api.md) lists the composables, components, import paths, doctor
findings and env of this area, each with its doc comment's first sentence. Composable
conventions: https://nuxt-backend.dev/docs/reference/nuxt/conventions.
