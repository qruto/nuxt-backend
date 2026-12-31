<!--
The listing in the Convex components directory. The form is behind a sign-in:
https://www.convex.dev/components/submit
Its exact fields and length limits were not visible from outside (checked 2026-12-31), so each
text below comes in the length the published listings use.
-->

### Name

nuxt-backend

### Short description

Sign-in, workspaces, billing with credits, email and metered AI for a Nuxt app, with the pages that use them.

### Description

`nuxt-backend` is a Convex component and a Nuxt module in one npm package. The component keeps accounts,
workspaces, subscriptions, credits, email deliveries, notifications and AI jobs in tables of its own. The
module adds the Vue composables and the pages: `/login`, `/pricing`, `/settings` and `/admin`.

You write your own Convex functions next to it with `user`, `member` and `admin` builders. Each checks the
caller before your code runs, and hands you the signed-in user and the workspace.

- Sign-in by email code and passkey, on Better Auth.
- Plans, prepaid credits and gifts from a catalog in code. Polar is the default provider; Stripe, Dodo
  Payments and Creem are experimental.
- Email in your brand through Resend, with an in-app inbox and web push.
- Model calls and streams that spend credits (experimental).
- Rate limits, feature flags, retention rules, and data export and deletion for every account.

It is made for Nuxt 4 apps. For another framework, use the components it builds on.

### Install

```bash
npx nuxt module add nuxt-backend
```

### Links

- npm: https://www.npmjs.com/package/nuxt-backend
- Repository: https://github.com/qruto/nuxt-backend
- Docs: https://nuxt-backend.dev/docs/start
- Demo app: https://github.com/qruto/nuxt-backend/tree/main/templates/panels (it runs on your machine with no
  account; there is no hosted copy)

### Category

"Full-Stack Drop-In Features" in the form, shown as "Backend" in the directory.

### Tags

nuxt, vue, auth, passkeys, billing, credits, email, ai
