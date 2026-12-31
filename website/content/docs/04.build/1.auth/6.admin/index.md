---
title: Run the admin console
description: "Make yourself an administrator, then use /admin to find accounts, change roles, ban spammers and visit an account to help someone. The console also shows activity, reports, billing and system health, and takes tabs of your own."
kind: how-to
capability: auth
api: /docs/reference/api/auth
source: src/convex/auth/admin/index.ts
navigation:
  title: Admin console
  icon: i-pixelarticons-crown
---

Every app has an admin console at `/admin`. Only administrators can see it. Anyone else gets a 404, so nobody can tell that it is there.

## Make the first administrator

A new app has no administrator. Sign in once with your own address, then run:

```bash
npx nuxt-backend doctor --fix
```

Enter your address when it asks. For production, add `--prod`. The console opens for you within fifteen minutes, or right away if you sign out and in again.

In a script, where nothing can answer a question, use this:

```bash
npx convex run backend:setUserRole '{"email":"you@example.com","role":"admin"}'
```

No browser can call that function. On a demo, or a preview with a public dev inbox, [set up a passkey first](#where-administrators-use-a-passkey). If your app isn't open to everyone yet, run `doctor --fix` once before you sign in too: it lets your address in ([Launch phases](/docs/build/growth/launch#change-the-phase)).

## The tabs

Some tabs are always there, and others appear once your app uses the feature behind them:

| Tab | What you do there | Shown |
|---|---|---|
| Users | Find an account by its address. See its devices and workspaces, change its role, ban it, or visit it. | Always |
| Workspaces | Look up a workspace, its members and invitations. Read-only. | Always |
| Activity | Read [everything that happened](/docs/build/auth/admin/audit-log) in the app. | Always |
| Reports | Decide on [content people reported](#review-reports). | With `admin.reports` |
| Flags | Turn features and [whole services](/docs/operate/flags) on or off. | Always |
| Access | Change the launch phase, and hand out [invite codes and links](/docs/build/growth/launch/invites). | Always |
| Waitlist | Let people in from the [waitlist](/docs/build/growth/launch/waitlist). | Always |
| Announcements | Show everyone [a notice](/docs/build/growth/engage/announcements), and email it. | Always |
| Inbox | Read and answer [mail and contact forms](/docs/build/email/inbound). | Always |
| Referrals | Review [referral rewards](/docs/build/growth/offers/referrals). | With `referrals` |
| Billing | Look up [cancellations, withdrawals and renewal consent](/docs/ship/compliance/subscriptions#what-is-kept-as-proof). | With `billing` |
| Queue | Watch the [job queue](/docs/build/ai/jobs/operate) and retry failed jobs. | With `backend/jobs.ts` |
| Costs | See [what AI costs](/docs/operate/monitoring#ai-cost-per-person), and who spends it. | With `ai` |
| Analytics | Follow the [growth funnel](/docs/build/growth/measure), and [revenue](/docs/build/growth/measure#revenue) once you bill. | Always |
| Moderation | See what the [safety check](/docs/build/ai/content-safety#set-a-moderation-policy) flagged. | With `ai` |
| Webhooks | Check deliveries from your providers and [replay one](/docs/ship/security/webhooks#replay-a-delivery). | Always |
| Suppressions | Lift a block on an [address that stopped getting email](/docs/build/email/delivery#let-an-address-get-mail-again). | Always |
| System | See what is connected, and what is missing. | Always |

The last column names a key of `defineBackend`, or the file a tab needs. You can [add tabs of your own](#add-your-own-admin-tabs).

## What an administrator may do

The Users tab has a button for each of these, which calls the route beside it:

| Action | Route | Asks for a recent sign-in |
|---|---|---|
| Change someone's role | `/admin/set-role` | yes |
| Ban an account, or lift a ban | `/admin/ban-user`, `/admin/unban-user` | yes |
| Visit an account | `/admin/impersonate-user` | yes |
| Turn email codes back on for a passkey-only account | `/admin/disable-passkey-only` | yes |
| Sign someone out everywhere | `/admin/revoke-user-sessions` | no, so you can protect an account quickly |

- **A ban signs the person out everywhere** and stops them from signing in until it ends. An email tells them until when, quotes your reason, and says how to contest it.
- **Write the reason for the person.** Say what they did and which of your terms or which law it breaks. The EU's Digital Services Act asks for this when you suspend someone over what they posted ([Moderation](/docs/ship/compliance/moderation)).
- **Tick "Don't tell them the reason" only when they must not learn it,** as in a fraud investigation. The email then says that you withhold it. The reason stays on the account for administrators.
- **You can't change your own role or ban yourself,** and you can't visit another administrator.
- **You can't change how another administrator signs in.** Their email address, phone number and password stay theirs, also for code of your own that calls `/admin/update-user` or `/admin/set-user-password`. The refusal is `forbidden`, reason `admin_target`.
- **A person hears of a new email address.** When your code changes it with `/admin/update-user`, the old address gets an email. The trail names the fields that changed, never what they held.
- **You can't change a workspace directly.** Visit one of its members instead.
- **Everything is rate limited and recorded,** so a stolen session can't ban a thousand accounts, and the trail shows who did what.

::warning
Before you turn email codes back on for someone who lost their passkey, check that they are who they say, and not only by email. Anyone who controls their mailbox can sign in afterwards.
::

## Visit an account

To help someone, look at the app from their account. "Impersonate" in the Users tab turns your session into a visit to it. You see the app exactly as they do, with a notice on top that says whose account it is and has a button to stop.

- **Thirty minutes at most.** Then the visit ends by itself.
- **Never to another administrator.** The console refuses with reason `admin_target`.
- **Always recorded.** The trail names you for the visit and everything done in it. The person sees in their own activity that an administrator acted as them, without your name.

During a visit you can look at everything the person can. You can also do some harmless things: change their name or picture, switch, create or rename a workspace, and cancel or decline an invitation.

You can't do anything that touches their security, money or membership. That includes changing passkeys or the email address, deleting or exporting the account, inviting or removing people, buying something and spending credits. Everything that isn't explicitly allowed is refused as `forbidden`, reason `impersonating`.

**Your own functions are different: a visit can call them** unless you say no. Add `sensitive: true` where money or access is at stake ([Protect backend functions](/docs/build/auth/access#ask-more-of-one-function)). Functions built with `admin`, or with `recentSignIn`, refuse a visit already.

`<AppShell>` and the packaged pages show the visit notice. In a layout of your own, add `<BackendNotices />`, so nobody forgets whose account they're in. `useAuth().impersonating` is `true` during a visit.

## Review reports

The Reports tab collects content that people reported, with the most reported first. For each one, hide the content, dismiss the report, or open the author's account. Each decision asks for a recent sign-in and is recorded, without naming who reported it.

The tab appears once you tell it how to show and hide your content, under `admin.reports` in `defineBackend`. [Keep content safe](/docs/build/ai/content-safety#review-reports) sets that up, and [Moderate user content](/docs/ship/compliance/moderation) explains the legal duties it helps with, such as appeals and the 48-hour limit for intimate images.

## Build your own admin page

`<AdminUsers>` and `<AdminWorkspaces>` work on any page, and `useAdminDirectory()` gives you the data for your own markup:

```vue [app/pages/admin/spam.vue]
<script setup lang="ts">
definePageMeta({ auth: { admin: true, hidden: true } })

const search = ref('')
const { users, hasMore, next, ban, error } = useAdminDirectory({ search, limit: 25 })
const { withReauthentication } = useReauthentication()

function banForADay(id: string) {
  return withReauthentication(() => ban(id, { reason: 'Spam', expiresIn: 24 * 60 * 60 * 1000 }))
}
</script>

<template>
  <label>Find by email <input v-model="search" type="search"></label>
  <p v-for="user in users" :key="user.id">
    {{ user.email }}
    <button type="button" @click="banForADay(user.id)">Ban for a day</button>
  </p>
  <button v-if="hasMore" type="button" @click="next()">More</button>
  <p v-if="error" role="alert">{{ error.message }}</p>
</template>
```

Pass `list: 'workspaces'` for workspaces, or `userId` or `workspaceId` for one in full. The other actions are `setRole`, `unban`, `allowSignInCodes`, `revokeSessions`, `impersonate` and `stopImpersonating`.

Behind it are four functions, which you can also call as `api.backend.<name>`:

::field-group
  :::field{name="listAdminUsers" type="query"}
  A page of accounts, newest first. `search` matches part of the address. A word of it, or the whole, finds an account of any age. A part from the middle of a word is looked for a few hundred accounts at a time. So a page can be empty while `isDone` is `false`: ask for the next one.
  :::

  :::field{name="getAdminUser" type="query"}
  One account with its workspaces and sessions, up to 100 of each. `truncated` says there are more.
  :::

  :::field{name="listAdminWorkspaces" type="query"}
  A page of workspaces, newest first. `search` matches part of the name, the same way.
  :::

  :::field{name="getAdminWorkspace" type="query"}
  One workspace with its members and open invitations, up to 100 of each.
  :::
::

They refuse anyone who isn't an administrator at that moment, so a demoted administrator is out on the next call. Build functions of your own with `admin` to get the same check ([Protect backend functions](/docs/build/auth/access#protect-backend-functions)).

## Add your own admin tabs

Keep the tools that only your team should see, such as a list to approve, in the console. A page under `app/pages/admin/` becomes a tab:

```vue [app/pages/admin/pulse.vue]
<script setup lang="ts">
import { api } from '#backend/api'

definePageMeta({
  auth: { admin: true, hidden: true },
  adminTab: { label: 'Pulse', icon: 'i-lucide-activity' },
})

const pulse = useQuery(api.pulse.read, {})
</script>

<template>
  <p v-if="pulse">Hello {{ pulse.name }}. The backend answers.</p>
</template>
```

```ts [backend/pulse.ts]
import { v } from 'convex/values'
import { admin } from './backend'

export const read = admin.query({
  args: {},
  returns: v.object({ name: v.string() }),
  handler: async ctx => ({ name: ctx.user.name || ctx.user.email }),
})
```

Open `/admin` and the tab is there, at its own address, `/admin/pulse`.

::warning
The page hides the screen, not the data. Build every function the tab calls with `admin`, which checks the role again on each call ([Protect backend functions](/docs/build/auth/access#protect-backend-functions)).
::

### What `adminTab` takes

| `adminTab` | What it does |
|---|---|
| `label` | The tab's name. Without it, the page works but the tab bar leaves it out. |
| `icon` | An icon class, if your app has an icon set. |
| `order` | Where it sits. The built-in tabs run from 10 (Users) to 170 (System), mostly ten apart, so `25` goes after Workspaces. Without it, your tab comes last. |

The console's own guard covers every page under `/admin`, also one that gets its address from `definePageMeta({ path })`. Repeating `auth` on your page, as above, keeps the rule where you read it.

### Write from a tab

Mutations and actions built with `admin` ask for a [recent sign-in](/docs/build/auth/access/step-up). Wrap the call in `withReauthentication`, or turn the question off for harmless changes with `recentSignIn: false`.

Record what your tools change with [`recordBackendEvent`](/docs/build/auth/admin/audit-log#record-your-own-events), so it shows in the Activity tab too.

`<AdminUsers>`, `<AdminWorkspaces>` and `<AuditLog>` also work inside a tab.

### Test a tab's function

```ts [backend/pulse.test.ts]
import { asUser, backendTest } from 'nuxt-backend/test'
import { expect, test } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'

const testApp = backendTest(schema, import.meta.glob('./**/*.ts'))

test('only an administrator reads the pulse', async () => {
  const t = testApp()
  const ada = await asUser(t)
  const grace = await asUser(t, { role: 'admin', email: 'grace@example.com' })
  await expect(ada.query(api.pulse.read, {})).rejects.toThrow()
  await expect(grace.query(api.pulse.read, {})).resolves.toBeDefined()
})
```

## Choose who is an administrator

By default, everyone with the `admin` role is an administrator. You can also name other roles in `adminRoles`, or single accounts by id in `adminUserIds`:

```ts [backend/backend.ts]
export const backend = defineBackend({
  ...config,
  admin: { adminRoles: ['admin', 'operator'] },
})
```

Everyone named there can open `/admin`, use the actions above and call your own `admin` functions. In your own pages, `auth: { admin: true }` and `useAuth().isAdmin` ask the same question. Don't check `role: 'admin'` instead: it misses everyone else on this list.

If you leave `admin` out, as in `adminRoles: ['operator']`, accounts that still have the `admin` role become ordinary ones. They can't list, change, ban or visit accounts, or give anyone a role. If you pass `roles` of your own in `auth.admin`, those say what each role may do.

## Where administrators use a passkey

An emailed code proves who owns an address only when the inbox is private. So on a `sandbox` deployment, and on a preview with a public dev inbox (`EMAIL_DEV_INBOX=1`), administrators use a passkey. Save one, turn on passkey-only at `/security`, and sign in again with it ([the steps, in order](/docs/ship/deploy/previews#become-the-administrator-of-a-preview)).

Until then, the session works as an ordinary person's. `/admin` says how to get in, and everything on this page is refused as `forbidden`, reason `passkey_only_admin`. It makes no difference whether the account took the role before or after it signed in. Production and local development ask for no passkey.

## Test it

This test lists the accounts as an administrator, and is refused as anyone else:

```ts [backend/admin.test.ts]
import { asUser, backendTest } from 'nuxt-backend/test'
import { expect, test } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'

const testApp = backendTest(schema, import.meta.glob('./**/*.ts'))

test('only an administrator can list accounts', async () => {
  const t = testApp()
  const ada = await asUser(t)
  const grace = await asUser(t, { role: 'admin' })
  const firstPage = { paginationOpts: { numItems: 10, cursor: null } }
  await expect(ada.query(api.backend.listAdminUsers, firstPage)).rejects.toThrow()
  expect((await grace.query(api.backend.listAdminUsers, firstPage)).page).toHaveLength(2)
})
```

## Good to know

Three things to plan for when you add pages to the console:

- **A page with a parameter**, such as `/admin/strips/[id]`, can't be a tab. Make the list page the tab and link to the detail. The list stays selected.
- **Your own `app/pages/admin.vue` replaces the console,** tab bar and guard included. The module then warns about each page under `/admin` without `auth`, in a build too. Give it `auth: { admin: true, hidden: true }`, or `auth: false` if everyone may open it.
- **The tab bar wraps** on small screens. If you have many small tools of your own, group them on one page.

## Related

- [Record and review activity](/docs/build/auth/admin/audit-log): the trail behind the Activity tab.
- [Require a recent sign-in](/docs/build/auth/access/step-up): why some actions ask again.
- [Monitor errors and uptime](/docs/operate/monitoring): the checks behind the System tab.
- [Protect pages and routes](/docs/build/auth/access/pages#hide-a-page-from-everyone-else): `hidden`, and rules on nested pages.
