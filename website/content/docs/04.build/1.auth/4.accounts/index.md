---
title: Accounts
description: "Let people manage their own account at /profile and /security. They change their name, language, email choices and address, and look after their passkeys, signed-in devices, sign-in alerts and authenticator app."
kind: how-to
capability: auth
api: /docs/reference/nuxt/composables#useemailchange
source: src/runtime/auth/components/account/ProfileSettings.vue
navigation:
  title: Profile
  icon: i-pixelarticons-avatar-circle
---

People can look after their own account without writing to you. A new app already has two pages for it:

- **`/profile`**: their name, avatar, language, email address, and which emails they get.
- **`/security`**: their passkeys and signed-in devices, recent activity, and the export and deletion of their data. [Manage passkeys and sessions](#manage-passkeys-and-sessions) covers it.

A third one, `/connected-apps`, comes with the `agents` key: people [connect an AI assistant](/docs/build/auth/accounts/assistants) to your app there.

Each page is one component, so you can put the same thing anywhere else:

```vue [app/pages/me.vue]
<script setup lang="ts">
definePageMeta({ auth: true })
</script>

<template>
  <ProfileSettings />
</template>
```

## Profile

### Name and avatar

To save a name or an avatar from a form of your own, call `updateProfile` with the fields that changed:

```vue [app/components/NameField.vue]
<script setup lang="ts">
const { user } = useAuth()
const { updateProfile, isPending, error } = useAccount()
const name = ref(user.value?.name ?? '')
</script>

<template>
  <form @submit.prevent="updateProfile({ name }).catch(() => {})">
    <label>Name <input v-model="name" autocomplete="name"></label>
    <button type="submit" :aria-disabled="isPending || undefined">Save</button>
    <p v-if="error" role="alert">{{ error.message }}</p>
  </form>
</template>
```

`updateProfile` takes `name`, `image` and `locale`. It never changes the email address, which needs [proof of both mailboxes](#a-new-email-address).

### Language

Each account has a language, and the package writes its emails in it. Sign-up takes it from the sign-in page. If your app uses `@nuxtjs/i18n` with two or more languages, `/profile` shows a language picker, and switching language anywhere in the app updates the account. Without `@nuxtjs/i18n`, save the language yourself with `updateProfile({ locale: 'de' })` ([Email languages](/docs/build/email/templates#the-recipients-language)).

### Email choices

`/profile` also lists the kinds of email and notification your app sends, each with a checkbox. The list appears once your app has any to choose from ([Let people choose their emails](/docs/build/email/preferences)).

### A new email address

The person enters a code from their current address, then one from the new address. That way, access to only one of the mailboxes isn't enough to move an account. `<ProfileSettings>` does this already. For a form of your own, `useEmailChange()` runs the same steps:

```ts
const change = useEmailChange({ onChanged: email => console.info(`Now ${email}`) })

change.newEmail.value = 'ada@new.example'
await change.start() // sends a code to the current address: step is 'confirm-current'
change.otp.value = '482913'
await change.confirmCurrent() // checks it, sends a code to the new address: 'verify-new'
change.otp.value = '193557'
await change.verifyNew() // checks it and moves the account: 'done'
```

The actions never throw. A failed step stays where it is, with the reason in `error`. After too many tries, `retryAfter` says how long to wait.

A change of address follows these rules:

- An account can start five changes an hour.
- If the new address already has an account, no code is sent and the page doesn't say so. That way nobody can use the form to find out who has an account.
- Your [`canSignIn`](/docs/build/auth/setup#gate-who-signs-in) is asked about the new address, with `purpose: 'email-change'`.
- An address that [can't receive email](/docs/build/email/delivery#addresses-that-stopped) is refused before a code is sent.
- An administrator visiting the account can't change its address or language.

::note
**The billing provider keeps the old address.** Receipts and payment emails still go there. Change it for them in the provider's dashboard, on the customer.
::

### Change the profile page

`<ProfileSettings>` has slots for each section: `identity`, `name`, `email`, `language` and `footer`. `:show-identity="false"` hides who is signed in.

It emits `name-saved`, `email-changed` and `error`, and its words are the `profile` [labels](/docs/build/ui/customize/labels). [Account components](/docs/reference/components/account#profilesettings) has the details.

## Manage passkeys and sessions

When someone worries about their account, `/security` is the one place to see what is signed in and stop it. To build a page of your own, use the same component and pick its sections:

```vue [app/pages/devices.vue]
<script setup lang="ts">
definePageMeta({ auth: true })
</script>

<template>
  <SecuritySettings :sections="['sessions', 'alerts']" />
</template>
```

The sections are `passkeys`, `two-factor`, `sessions`, `alerts` and `danger`, which signs this browser out. The full page also shows the account's last year of activity, and lets people [export or delete their account](/docs/build/auth/accounts/data).

For markup of your own, use the composable behind each section.

### Signed-in devices

`useSessions()` is a live list of where the person is signed in:

```vue [app/components/DeviceList.vue]
<script setup lang="ts">
const { sessions, current, revoke, revokeOthers } = useSessions()
</script>

<template>
  <ul>
    <li v-for="session in sessions" :key="session.id">
      {{ session.device ?? 'Unknown device' }}
      <span v-if="session.id === current?.id">This device</span>
      <button v-else type="button" @click="revoke(session.id)">Sign out</button>
    </li>
  </ul>
  <button type="button" @click="revokeOthers()">Sign out everywhere else</button>
</template>
```

`session.device` is a label such as `Chrome · macOS`. The list holds up to 100 sessions, and `sessions` is `undefined` while it loads. Signing out a device never asks for a recent sign-in, so a worried person can do it at once.

### Sign-in alerts

When an account signs in from a device it hasn't used before, the person gets an email and an [in-app notification](/docs/build/email/notifications). The sign-in also shows on `/security`, with a button to sign that device out. Alerts are on by default and need no setup.

- **The first device sends nothing,** and neither does an administrator's visit.
- **A device counts as known for a year** after it was last used, even if its session expired. Someone who comes back after a longer break gets an alert.
- **At most one email a day** goes out for the same browser and system.
- **People can turn the email off** in their [notification preferences](/docs/build/email/preferences#notification-channels). The one exception is a sign-in with a recovery code, which always sends an email.

::note
The package recognizes a device by its browser, system and network, and stores only a keyed hash of them. A browser update or a new network can make a known device look new, and a careful attacker can imitate one. So an alert is a reason to look, not proof.
::

`useSignInAlerts()` gives you the alerts for your own markup. `bind` holds the attributes of each element, and `sentence(alert)` returns the translated text:

```vue [app/components/SignInAlerts.vue]
<script setup lang="ts">
const { alerts, bind, sentence, canSignOut, labels } = useSignInAlerts()
</script>

<template>
  <ul v-bind="bind.root">
    <li v-for="alert in alerts" :key="alert.at" v-bind="bind.alert(alert)">
      {{ sentence(alert) }}
      <button v-if="canSignOut(alert)" v-bind="bind.signOut(alert)">{{ labels.t('alertSignOut') }}</button>
    </li>
  </ul>
</template>
```

Your own code can react too. Each alert is the event `auth.new_device` on the activity trail, and the `event:recorded` hook runs for it ([Hear of every event](/docs/build/auth/admin/audit-log#hear-of-every-event)).

### Passkeys

`usePasskeys()` lists the person's passkeys, and adds, renames and removes them. Adding and removing ask for a [recent sign-in](/docs/build/auth/access/step-up), so wrap them in `withReauthentication`:

```vue [app/components/PasskeyList.vue]
<script setup lang="ts">
const { passkeys, add, remove, error } = usePasskeys()
const { withReauthentication } = useReauthentication()
</script>

<template>
  <ul>
    <li v-for="passkey in passkeys" :key="passkey.id">
      {{ passkey.name }}
      <button type="button" @click="withReauthentication(() => remove(passkey.id))">Remove</button>
    </li>
  </ul>
  <button type="button" @click="withReauthentication(() => add({ name: 'Laptop' }))">Add a passkey</button>
  <p v-if="error" role="alert">{{ error.message }}</p>
</template>
```

`<AppShell>` includes the dialog that asks. On a page outside it, add `<ReauthenticateDialog />` ([Ask in the UI](/docs/build/auth/access/step-up#ask-in-the-ui)). The actions reject when they fail, and also when the person closes the browser's passkey prompt.

`capabilities` says what this browser can do with passkeys. Use it to hide a button that can't work: `capabilities?.passkeyPlatformAuthenticator !== false`.

#### Passkey-only

A person with at least one passkey can turn email codes off, so access to their mailbox isn't enough to sign in. `<SecuritySettings>` shows the switch. In your own markup, `setPasskeyOnly(true)` turns it on and returns `{ recoveryCode }`. It needs a recent sign-in, so wrap it in `withReauthentication` too.

::warning
Show the recovery code and tell the person to save it. It appears once, and the package keeps only a hash. Without the code and without a passkey, only an administrator can let them back in.
::

Passkey-only also changes what the account can do:

- Turning it on signs out every other session of the account.
- Calling `setPasskeyOnly(true)` again makes a new recovery code, and the old one stops working.
- The last passkey of such an account can't be removed. Allow codes again first, with `setPasskeyOnly(false)`.

[Passkey-only accounts](/docs/build/auth/sign-in#passkey-only-accounts) explains what people see at sign-in and how recovery works.

### An authenticator app

People can add a second step after the email code: a six-digit code from an authenticator app. Signing in with a passkey skips it, because a passkey already checks both the device and the person. `useTwoFactor()` runs the setup:

1. `start()` fills `pendingSetup` with a `totpURI` to show as a QR code, the `secret` to type by hand, and ten `backupCodes`, which are shown once.
2. `confirm(code)` checks the first code from the app and turns the step on. Until then, sign-in doesn't change.
3. `disable()` turns it off, and `regenerateBackupCodes()` replaces the backup codes.

::warning
`totpURI` contains the secret. Draw the QR code in the browser, as `<SecuritySettings>` does, and never send the link to a service that draws one.
::

`enabled` says whether the second step is on. `start`, `disable` and `regenerateBackupCodes` need a recent sign-in. The secret and the backup codes are stored encrypted.

At sign-in, the person has ten minutes to enter the code, and can skip this step on the same device for 30 days. Every device asks for the code again once the person:

- signs out another device, every other device, or everywhere;
- turns the app off or sets it up again;
- turns on passkey-only sign-in.

The same happens when an administrator signs the person out or bans them. An ordinary sign-out keeps the device trusted.

### Change the security page

`<SecuritySettings>` has slots for every section (`passkeys`, `two-factor`, `sessions`, `alerts`, `danger`, `footer`) and for one row (`passkey`, `session`). Pass `confirm` to use your own "are you sure" dialog before a passkey is removed. The component's words are the `security` [labels](/docs/build/ui/customize/labels), and each section is a [part you can swap](/docs/build/ui/customize/parts). [Account components](/docs/reference/components/account#securitysettings) lists its events.

### What the security page refuses

| Refused with | When |
|---|---|
| [`reauthentication_required`](/docs/reference/backend/errors#reauthentication_required) | A passkey or the authenticator app is changed with a sign-in older than ten minutes. |
| [`forbidden`](/docs/reference/backend/errors#forbidden), reason `impersonating` | An administrator tries to change a passkey or the authenticator app during a visit. |
| [`invalid_input`](/docs/reference/backend/errors#invalid_input) on `passkeys` | Passkey-only is turned on without a passkey, or its last passkey is removed. |
| `invalid_input` on `twoFactorCode` | A wrong code from the app. |

### Test the list of devices

```ts [backend/security.test.ts]
import { asUser, backendTest } from 'nuxt-backend/test'
import { expect, test } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'

const testApp = backendTest(schema, import.meta.glob('./**/*.ts'))

test('lists the caller\'s sessions, never their tokens', async () => {
  const ada = await asUser(testApp(), { email: 'ada@example.com' })
  const sessions = await ada.query(api.backend.listSessions, {})
  expect(sessions).toHaveLength(1)
  expect(sessions?.[0]).not.toHaveProperty('token')
})
```

## Related

- [Export and delete an account](/docs/build/auth/accounts/data): what people can take with them, and what a deletion erases.
- [Record consents](/docs/build/auth/accounts/consents): terms, opt-ins, cookies and a minimum age.
- [Connect AI assistants](/docs/build/auth/accounts/assistants): let people use your app from Claude, ChatGPT or Cursor.
- [App shell](/docs/build/ui/app-shell): the account menu in your header.
- [Sign users in](/docs/build/auth/sign-in#passkeys): passkeys at sign-in.
- [Record and review activity](/docs/build/auth/admin/audit-log): the trail behind the recent activity.
