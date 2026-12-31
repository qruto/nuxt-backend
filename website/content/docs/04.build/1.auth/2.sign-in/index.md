---
title: Sign users in
description: "Sign people in with an email code or a passkey, on the ready-made /login page or one of your own. Read the session with useAuth, and set up passkey autofill, passkey-only accounts and account recovery."
kind: how-to
capability: auth
api: /docs/reference/nuxt/composables#useloginflow
source: src/runtime/auth/composables/use-login-flow.ts
navigation:
  icon: i-pixelarticons-login
---

A person types their email address, gets a six-digit code, and is signed in. The first time, this creates their account. Then they can save a passkey, so the next sign-in takes a fingerprint and no code.

The whole flow is ready at `/login`, and you write nothing to use it. To try it before you have an app, [run the playground](/docs/start/playground).

## Read who is signed in

`useAuth()` gives you the session in any page or component:

```vue [app/pages/account.vue]
<script setup lang="ts">
definePageMeta({ auth: true })

const { user, signOut } = useAuth()

async function leave() {
  await signOut()
  await navigateTo('/')
}
</script>

<template>
  <p>Signed in as {{ user?.email }}</p>
  <button type="button" @click="leave">Sign out</button>
</template>
```

| Field | What it holds |
|---|---|
| `user` | The account (`id`, `email`, `name`, `image`, `banned`), or `null`. |
| `session` | The current session, or `null`. |
| `isAdmin` | Whether the person is an [administrator](/docs/build/auth/access#check-a-role). |
| `role`, `hasRole(role)` | The [app-wide role](/docs/build/auth/access#roles), and a check for one role or any of a list. |
| `isLoading` | `true` while the session is still loading. |
| `isSignedIn` | `true` once there is a session. Use it to choose what to show. |
| `isAuthenticated` | `true` once the backend connection has the session too. Use it before you ask for data. |
| `impersonating` | `true` while an administrator [visits the account](/docs/build/auth/admin#visit-an-account). |
| `signOut()` | Ends the session in this browser. Where the person goes next is up to you. |

On each page load, `isSignedIn` turns `true` a moment before `isAuthenticated`. A query sent in between is refused as `unauthenticated`, so pass `'skip'` until `isAuthenticated` is `true` ([Signed-in reads](/docs/build/data/read-write#signed-in-reads)).

## Drive the flow from your own page

To restyle the ready-made form, start with [Build a custom sign-in page](/docs/build/auth/sign-in/custom-page). When you want all the markup to be yours, `useLoginFlow()` gives you the current step, the fields and the error. You show the step and call its action:

```vue [app/pages/login.vue]
<script setup lang="ts">
const flow = useLoginFlow({ autofill: true, onSuccess: () => navigateTo('/app') })
const { step, email, otp, isPending, error, passkeyRequired } = flow
</script>

<template>
  <form v-if="step === 'choose' || step === 'request-code'" @submit.prevent="isPending || flow.sendCode()">
    <label>Email <input v-model="email" type="email" autocomplete="username webauthn"></label>
    <button type="submit" :aria-disabled="isPending || undefined">Email me a code</button>
    <button type="button" @click="flow.signInWithPasskey()">Use a passkey</button>
  </form>
  <form v-else-if="step === 'verify-code'" @submit.prevent="isPending || flow.verifyCode()">
    <label>Code <input v-model="otp" inputmode="numeric" autocomplete="one-time-code"></label>
    <button type="submit" :aria-disabled="isPending || undefined">Sign in</button>
  </form>
  <div v-else-if="step === 'passkey-offer'">
    <button type="button" @click="flow.addPasskey()">Save a passkey</button>
    <button v-if="!passkeyRequired" type="button" @click="flow.skipPasskey()">Not now</button>
  </div>
  <p v-if="error" role="alert">{{ error.message }}</p>
</template>
```

This example covers `choose`, `request-code`, `verify-code` and `passkey-offer`. A real page needs markup for every step your app can reach. Use `aria-disabled` on a busy button, as above: `disabled` would drop keyboard focus ([Accessibility](/docs/build/ui/accessibility)).

### The steps

`step` holds one of these names. An action that succeeds moves the flow to the next step:

| Step | What the person does | Action | Next |
|---|---|---|---|
| `choose` | Picks a passkey or a code. | `signInWithPasskey()`, `goTo('request-code')` | `request-code`, or done |
| `request-code` | Types an address. | `sendCode()` | `verify-code` |
| `verify-code` | Types the code. | `verifyCode()` | `passkey-offer`, or one of the steps below |
| `passkey-offer` | Saves a passkey, or declines. | `addPasskey()`, `skipPasskey()` | Done: `onSuccess` runs |
| `two-factor` | Types a code from their authenticator app, or a backup code. | `verifyTwoFactor()` | `passkey-offer` |
| `recover` | Types their address and recovery code, after losing a passkey. | `recover()` | `passkey-offer`, which they can't skip |
| `age` | Types their age, once, if you set a [minimum age](/docs/build/auth/accounts/consents#set-a-minimum-age). | `submitAge()` | `passkey-offer` |
| `invite-code` | Types an invite code, while the app is [invite only](/docs/build/growth/launch). | `redeemInviteCode()` | `passkey-offer` |
| `waitlisted` | Reads their place, while the app has a [waitlist](/docs/build/growth/launch/waitlist). | `goTo('invite-code')` | `invite-code`, if they have one |
| `undeliverable` | Reads that their address [can't receive email](/docs/build/email/delivery#addresses-that-stopped). | `goTo('request-code')` | `request-code` |

`two-factor` appears for an account that added an [authenticator app](/docs/build/auth/accounts#an-authenticator-app). The person has ten minutes to finish it. After that, `verifyTwoFactor()` fails with reason `two_factor_expired`, and `goTo('request-code')` starts again.

### Options and fields

`useLoginFlow()` takes these options, and none is required:

| Option | Default | What it does |
|---|---|---|
| `onSuccess` | none | Runs once the person is signed in and has answered the passkey offer. |
| `validateEmail` | a basic check | `(email) => boolean \| string` runs before a code is sent. Return a string to show your own message. |
| `autofill` | `false` | Offers saved passkeys inside the email field ([below](#passkey-autofill)). |
| `preferLastMethod` | `false` | Opens on the way this browser last signed in. |

Beside the actions above, it returns:

| Returned | What it holds |
|---|---|
| `email`, `otp`, `twoFactorCode`, `recoveryCode`, `inviteCode`, `age` | The fields, to bind to inputs. After `recover()`, `recoveryCode` holds the new code: show it once. |
| `withBackupCode`, `trustDevice` | On `two-factor`: whether the code is a backup code, and whether to skip this step on this device for 30 days. |
| `isPending` | `true` while an action runs. |
| `error` | Why the last action failed: `{ code, data, message }`, or `null`. Clear it with `clearError()`. |
| `retryAfter` | Seconds to wait after too many tries, or `null`. |
| `emailValid`, `webAuthnSupported` | Whether the address looks right, and whether this browser can use passkeys. |
| `passkeyRequired` | `true` when the passkey offer can't be skipped. |
| `waitlist` | The person's place on the waitlist. |
| `lastMethod` | How this browser last signed in: `'passkey'`, `'email-otp'` or `null`. |
| `goTo(step)`, `reset()` | Moves to a step, or starts over with empty fields. |
| `bind` | Attributes for your own inputs and buttons, labels and accessibility included ([Build on the composables](/docs/build/ui/customize/parts#build-on-the-composables)). |

## Passkeys

A passkey is a key that the person's device or password manager keeps for your app. Signing in with it needs no emailed code.

### The passkey offer

After a code sign-in, the flow offers to save a passkey. "Not now" finishes the sign-in without one, and the next code sign-in offers again. A browser that can't save a passkey never shows the offer.

Every passkey checks the person as well as the device, with a fingerprint, a face or the device's PIN. It does so when the passkey is saved and at each sign-in. A security key without a PIN is refused until it has one.

### Passkey autofill

With `autofill: true`, the browser offers saved passkeys in the email field, the way it fills a saved password. The field's `autocomplete` must end in `webauthn`, as in the example above. `<AuthForm>` does this already.

`preferLastMethod: true` opens the page on the way this browser signed in last time, so you can mark that button "Last used". It needs a cookie that isn't strictly necessary, so the package sets it only when the person [allows optional storage](/docs/build/auth/accounts/consents#ask-before-optional-storage). Until then `lastMethod` is `null`. To follow a consent tool of your own, pass Better Auth's `lastLoginMethod` plugin in `authOptions.plugins` with your own `beforeStoreCookie`.

### Keep the browser's passkey list in step

When someone removes a passkey on `/security`, or changes their name or address, the package tells the browser. The device then stops offering a passkey that no longer works. Chrome, Edge and Safari 26 support this. Other browsers keep offering the old passkey until the person deletes it from the device.

### Passkey-only accounts

A person with a passkey can turn email codes off for their account, so someone who gets into their mailbox can't sign in. They do it on `/security`, and [Manage passkeys and sessions](/docs/build/auth/accounts#passkey-only) covers that side. At sign-in:

- **A code request sends an email without a code.** It says that this account signs in with a passkey, and how to recover without one. The page shows the same answer as for any address, so it never reveals how an account signs in.
- **"Lost your passkey?" starts a recovery.** The person types their address and the recovery code they saved. They must then save a new passkey within fifteen minutes. Until they do, the session can save that passkey or sign out, and nothing else.
- **Each recovery code works once.** A new one replaces it, shown next to the passkey offer. The package emails the person that a recovery happened, with the device, place and time.

::warning
A person who loses every passkey and the recovery code can only get back in through you. Check who is asking, then turn codes back on from their account in the [admin console](/docs/build/auth/admin).
::

## Codes work only where they were asked for

Three things protect an emailed code:

- **It works in one browser.** A code typed in any other than the one that asked for it is refused, so a code read over someone's shoulder or typed into a fake page is useless. The person sees "This code works only in the browser where you asked for it."
- **It lasts five minutes and three guesses.** An address can also check at most ten codes an hour.
- **The email says who asked.** It names the browser, the approximate place and the time, so people can ignore a request that wasn't theirs. On Vercel, the place is the country. It is the city too once you set [`PROTECTION_PROOF_SECRET`](/docs/build/auth/sign-in/bots): your server's signature proves that nobody made the city up. Other hosts provide no place, so the email leaves it out.

The package sends codes and never links. Mail scanners open the links in a message, and would use up a sign-in link before the person sees it.

## What happens when…

An action never throws. The flow stays on its step with the reason in `error`, so show `error.message` and check `error.code` where you want words of your own:

| `error.code` | When |
|---|---|
| [`rate_limited`](/docs/reference/backend/errors#rate_limited) | Too many tries. `retryAfter` says how long to wait. |
| [`invalid_input`](/docs/reference/backend/errors#invalid_input) | A wrong or expired code, a malformed address, a wrong recovery or invite code. `error.data.field` names the field. Reason `other_browser` means the code was asked for in another browser. |
| [`forbidden`](/docs/reference/backend/errors#forbidden), reason `banned` | The account is banned. `until` says when a temporary ban ends. |
| `forbidden`, reason `sign_in_refused` | Your [`canSignIn`](/docs/build/auth/setup#gate-who-signs-in) refused. |
| `forbidden`, reason `bot_check` | The [bot check](/docs/build/auth/sign-in/bots) failed. |
| `forbidden`, reason `under_age` | The person is under your minimum age. |
| [`unavailable`](/docs/reference/backend/errors#unavailable) | Anything else, such as email that isn't set up. |

## Limits on codes and attempts

These are the defaults, and [Tune rate limits](/docs/ship/security/rate-limits) shows how to change them:

- **Codes sent:** five a minute per address. The whole app sends 300 an hour to people with an account, and 200 to new addresses. Each one is an email on your provider's bill.
- **Passkey attempts:** 30 a minute per network address.
- **Recovery:** one code per account. Its limits apply per network address and to the whole app, never per email address, so nobody can lock a person out of their own recovery.

## Test it

End to end, read the code from the [dev inbox](/docs/test/sandboxes#read-test-mail-in-the-dev-inbox). The email takes a moment to arrive, so poll for it ([Run end-to-end tests](/docs/test/e2e)):

```ts [tests/sign-in.spec.ts]
import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'

const latestCode = (address: string) =>
  JSON.parse(execFileSync('npx', ['nuxt-backend', 'email', 'inbox', address, '--json'], { encoding: 'utf8' })).data.code

test('signs in with a code', async ({ page }) => {
  const address = `delivered+e2e-${Date.now()}@resend.dev`
  await page.goto('/login')
  await page.getByRole('button', { name: 'Continue with email' }).click()
  await page.getByRole('textbox', { name: 'Email' }).fill(address)
  await page.getByRole('button', { name: 'Email me a code' }).click()

  await expect.poll(() => latestCode(address), { timeout: 30_000 }).toBeTruthy()
  await page.getByRole('textbox', { name: 'Code' }).fill(latestCode(address))
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('button', { name: 'Not now' }).click()

  await expect(page).toHaveURL('/')
})
```

## Related

- [Build a custom sign-in page](/docs/build/auth/sign-in/custom-page): slots, parts and your own markup.
- [Stop bots](/docs/build/auth/sign-in/bots): the check before a code is sent.
- [Protect pages and routes](/docs/build/auth/access/pages): what sends people to `/login`, and what happens when a session ends.
- [Who can do what](/docs/ship/security/access#sign-in): how sign-in resists guessing.
- [`useLoginFlow`](/docs/reference/nuxt/composables#useloginflow): the full reference.
