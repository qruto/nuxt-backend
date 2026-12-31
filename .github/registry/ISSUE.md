<!--
The nuxt/modules "Module Listing Request" issue form, field by field.
Title: [Module Listing Request]: `nuxt-backend`
https://github.com/nuxt/modules/issues/new?template=module_request.yml
-->

### Description

`nuxt-backend` gives a Nuxt app its complete backend on [Convex](https://convex.dev), from one module:

- **Sign-in** by email code and passkey, with no passwords, plus workspaces, invitations and an admin console.
- **Billing** from a catalog in code: plans, prepaid credits and gifts, with a pricing page, checkout and a
  customer portal. Polar is the default provider; Stripe, Dodo Payments and Creem are experimental.
- **Email and notifications** in the app's own brand and languages, with an in-app inbox and web push.
- **Metered AI**: model calls and streams that spend credits, generation jobs and chat (experimental).
- **Data**: live queries, search, file uploads and background jobs.
- **Tools**: a CLI whose `doctor` checks the project and the deployment, a Nuxt DevTools tab, test helpers,
  and skills for coding agents.

It adds the pages too (`/login`, `/pricing`, `/settings`, `/admin`), which an app restyles or replaces with
its own. It builds on [`nuxt-convex-module`](https://nuxt.com/modules/nuxt-convex-module), which is already
listed: that one connects Nuxt to Convex, this one adds the product features on top.

A new app runs on your machine with no account:

```bash
npm create nuxt@latest my-app -- -t gh:qruto/nuxt-backend/templates/starter
cd my-app
npx nuxt-backend dev --anonymous
```

Docs: https://nuxt-backend.dev. A finished app to run locally: https://nuxt-backend.dev/docs/start/playground.
MIT, released with npm provenance. I maintain it. The entry for `modules/` is ready to copy, if a pull
request is easier for you: https://github.com/qruto/nuxt-backend/blob/main/.github/registry/backend.yml

### Repository

https://github.com/qruto/nuxt-backend

### npm

https://www.npmjs.com/package/nuxt-backend

### Nuxt Compatibility

Nuxt 4 (`^4.7.0`), not Nuxt 5 yet. Node >= 24.11, Convex >= 1.49.
