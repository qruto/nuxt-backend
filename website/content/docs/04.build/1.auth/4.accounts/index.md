---
title: Accounts
description: "What people manage about their own account: the /profile and /security pages, their name, avatar, language and email choices, and moving an account to a new email address with a code from each mailbox."
kind: how-to
capability: auth
playground: /playground/profile
api: /docs/reference/api/composables#useemailchange
source: src/runtime/auth/components/account/ProfileSettings.vue
navigation:
  title: Accounts and profile
  icon: i-lucide-circle-user
---

People can look after their own account without writing to you. A new app already has two pages for it:

- **`/profile`**: their name, avatar, language, email address, and which emails they get.
- **`/security`**: their passkeys and signed-in devices, recent activity, and the export and deletion of their data. [Manage passkeys and sessions](/docs/build/auth/accounts/security) covers it.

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

To save them from a form of your own, call `updateProfile` with the fields that changed:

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

It takes `name`, `image` and `locale`. It never changes the email address, which needs [proof of both mailboxes](#a-new-email-address).

### Language

Each account has a language, and the package writes its emails in it. Sign-up takes it from the sign-in page. If your app uses `@nuxtjs/i18n` with two or more languages, `/profile` shows a language picker, and switching language anywhere in the app updates the account. Without it, save one yourself with `updateProfile({ locale: 'de' })` ([Email languages](/docs/build/email/templates/languages#the-recipients-language)).

### Email choices

`/profile` also lists the kinds of email and notification your app sends, each with a checkbox. It appears once your app has any to choose from ([Let people choose their emails](/docs/build/email/preferences)).

### A new email address

The person enters a code from their current address, then one from the new address. So nobody can move an account by getting into just one of the mailboxes. `<ProfileSettings>` does this already. For a form of your own, `useEmailChange()` takes you through it:

```ts
const change = useEmailChange({ onChanged: email => console.info(`Now ${email}`) })

change.newEmail.value = 'ada@new.example'
await change.start() // sends a code to the current address: step is 'confirm-current'
change.otp.value = '482913'
await change.confirmCurrent() // checks it, sends a code to the new address: 'verify-new'
change.otp.value = '193557'
await change.verifyNew() // checks it and moves the account: 'done'
```

The actions never throw. A failed step stays where it is, with the reason in `error`, and `retryAfter` after too many tries.

- An account can start five changes an hour.
- If the new address already has an account, no code is sent and the page doesn't say so. That way nobody can use the form to find out who has an account.
- Your [`canSignIn`](/docs/build/auth/setup#gate-who-signs-in) is asked about the new address, with `purpose: 'email-change'`.
- An address that [can't receive email](/docs/build/email/delivery#addresses-that-stopped) is refused before a code is sent.
- An administrator visiting the account can't change its address or language.

::note
**The billing provider keeps the old address.** Receipts and payment emails still go there. Change it for them in the provider's dashboard, on the customer.
::

### Change the page

`<ProfileSettings>` has slots for each section: `identity`, `name`, `email`, `language` and `footer`. `:show-identity="false"` hides who is signed in. It emits `name-saved`, `email-changed` and `error`, and its words are the `profile` [labels](/docs/build/ui/customize/labels). [Account components](/docs/reference/components/account#profilesettings) has the details.

## Related

- [Manage passkeys and sessions](/docs/build/auth/accounts/security): the `/security` page.
- [Export and delete an account](/docs/build/auth/accounts/data): what people can take with them, and what a deletion erases.
- [Record consents](/docs/build/auth/accounts/consents): terms, opt-ins, cookies and a minimum age.
- [App shell](/docs/build/ui/app-shell): the account menu in your header.
