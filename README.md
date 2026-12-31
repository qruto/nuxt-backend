<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/qruto/nuxt-backend/main/.github/assets/hero-dark.svg">
  <img src="https://raw.githubusercontent.com/qruto/nuxt-backend/main/.github/assets/hero-light.svg" alt="nuxt-backend — the backend for client apps on Nuxt and Convex" width="560">
</picture>

# nuxt-backend

[![Nuxt][nuxt-src]][nuxt-href]
[![Convex][convex-src]][convex-href]
[![npm version][npm-version-src]][npm-version-href]
[![npm downloads][npm-downloads-src]][npm-downloads-href]
[![Tests][tests-src]][tests-href]
[![Coverage][coverage-src]][coverage-href]
[![License][license-src]][license-href]
[![OpenSSF Scorecard][scorecard-src]][scorecard-href]

One [Nuxt](https://nuxt.com) module that gives an app its complete backend: sign-in, workspaces, plans and credits, email, notifications, metered AI, and the pages that use them. Install it, and people can sign in to your app. Add a price list and a billing provider's token, and they can pay for it.

It runs on [Convex](https://convex.dev), a live database with server functions, with [Better Auth](https://www.better-auth.com) inside. Add the others when you need them: [Polar](https://polar.sh) to sell, [Resend](https://resend.com) for email, [Vercel](https://vercel.com) or another host to go live, and [Sentry](https://sentry.io) for error reports. Your code calls `useBilling()` or `api.backend.<name>`, never a provider's API. In development each provider runs in its own test mode, so you build against the real thing and no money moves.

**Documentation:** [nuxt-backend.dev](https://nuxt-backend.dev/docs/start), with a [playground](https://nuxt-backend.dev/docs/start/playground), a finished app that you run on your own machine.

**Requirements:** Nuxt ≥ 4.7.0 (not Nuxt 5 yet) and Node ≥ 24.11.

## What you get

- **Auth:** sign-in by email code and passkey, with no passwords. Workspaces with invitations, an admin console, and data export and deletion for every account.
- **Billing:** plans, prepaid credits and gifts from a catalog in code, with a pricing page, checkout and a customer portal. Polar is the default. Stripe Managed Payments, Dodo Payments and Creem are experimental.
- **Email and notifications:** every email your app needs, in your brand and each person's language, with an in-app inbox and web push.
- **AI:** model calls and streams that spend credits, generation jobs, chat, and moderation. Experimental.
- **Data:** live queries, search, file uploads, background jobs and retention rules.
- **Growth:** launch phases, a waitlist, invites, referrals, promotions and announcements.
- **Protection and operations:** rate limits, bot checks, feature flags, error reports and revenue metrics.
- **The pages:** `/login`, `/pricing`, `/settings`, `/admin` and more. Change them with CSS tokens, words, slots or your own page at the same path.
- **Tools:** a CLI with `doctor` and encrypted weekly backups, a DevTools tab, test helpers, and skills for coding agents.

The [Feature map](https://nuxt-backend.dev/docs/reference/feature-map) lists every feature with its status, and the [Roadmap](https://nuxt-backend.dev/docs/start/roadmap) what waits for a later release.

<!-- START: Include on https://convex.dev/components -->

## Quick start

**A new app.** It needs no account anywhere, since it runs on a local Convex deployment:

```bash
npm create nuxt@latest my-app -- -t gh:qruto/nuxt-backend/templates/starter
cd my-app
npx nuxt-backend dev --anonymous
```

**An app you already have:**

```bash
npx nuxt module add nuxt-backend
npx nuxt-backend dev --anonymous
```

Open `http://localhost:3000/login` and sign in. With no email provider connected, the code prints in your terminal. The first run sets the variables it needs, so there is nothing to copy into `.env`.

**With a coding agent,** paste this into Claude Code, Cursor, Codex or any agent that runs commands in your project. It asks before it logs in to Convex or touches your accounts:

```text
Install nuxt-backend, the backend for client apps on Nuxt and Convex, in this project:
run `npx -y skills@1.7.0 add https://nuxt-backend.dev --skill nuxt-backend -y`,
then follow .agents/skills/nuxt-backend/references/install.md.
```

> **Strict pnpm:** add `publicHoistPattern: ['@convex-dev/*']` to `pnpm-workspace.yaml`, so Convex finds the bundled components ([Using strict pnpm](https://nuxt-backend.dev/docs/start/installation#using-strict-pnpm)).

The [Quickstart](https://nuxt-backend.dev/docs/start/quickstart) goes on to sell credits in Polar's sandbox.

## How it works

`backend/` is your Convex functions folder, and one file in it sets up the whole backend. `init` writes it for you:

```ts
// backend/backend.ts
import { defineBackend } from 'nuxt-backend/server'
import { config } from './config.generated'

export * from 'nuxt-backend/api'

export const backend = defineBackend(config)
export const { user, member, admin } = backend.functions
```

The `export *` line deploys the package's own functions as `api.backend.<name>`. To turn a part on or change it, add its key to `defineBackend`: `billing`, `ai`, `limits`, `hooks`.

Build your own functions with `user`, `member` and `admin`. Each checks the caller before your code runs. This one reads a `strips` table you add in `backend/schema.ts`:

```ts
// backend/strips.ts
import { v } from 'convex/values'
import { member } from './backend'

export const list = member.query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    const strips = await ctx.db.query('strips')
      .withIndex('by_workspace', q => q.eq('workspaceId', ctx.workspace.id))
      .take(50)
    return strips.map(strip => strip.title)
  },
})
```

Then use them on a page. The list updates by itself in every open tab:

```vue
<!-- app/pages/strips.vue -->
<script setup lang="ts">
import { api } from '#backend/api'

definePageMeta({ auth: { workspace: true } })

const { isAuthenticated } = useAuth()
const strips = useQuery(api.strips.list, () => (isAuthenticated.value ? {} : 'skip'))
</script>

<template>
  <ul>
    <li v-for="(title, index) in strips" :key="index">{{ title }}</li>
  </ul>
</template>
```

Connect a provider when you need it: put its key in `.env.local`, then run `npx nuxt-backend env push`. `npx nuxt-backend doctor` says what is missing.

The live queries, server rendering and auth plumbing underneath come from [`nuxt-convex-module`](https://github.com/qruto/nuxt-convex-module), installed and set up for you. Use it alone if you only want Convex in Nuxt.

<!-- END: Include on https://convex.dev/components -->

## Documentation

| Tab | What it covers |
|---|---|
| [Start](https://nuxt-backend.dev/docs/start) | The quickstart, installation, the tutorial, coding agents |
| [Build](https://nuxt-backend.dev/docs/build) | Auth, billing, email, AI, data, growth, the interface |
| [Test](https://nuxt-backend.dev/docs/test) | The providers' test modes, the dev inbox, function, page and browser tests |
| [Ship](https://nuxt-backend.dev/docs/ship) | Deploying, the checklist, security, legal duties |
| [Operate](https://nuxt-backend.dev/docs/operate) | Monitoring, flags, runbooks, backups, releases |
| [Reference](https://nuxt-backend.dev/docs/reference) | Every [composable](https://nuxt-backend.dev/docs/reference/nuxt/composables), [component](https://nuxt-backend.dev/docs/reference/components), option, variable and command |

[STABILITY.md](./STABILITY.md) says what a version number promises and which parts are experimental. [CHANGELOG.md](./CHANGELOG.md) lists every release.

## Templates and examples

Create any of them with `npm create nuxt@latest my-app -- -t gh:qruto/nuxt-backend/<path>`:

- [`templates/starter`](./templates/starter): the app to build on. It has a home page with your prices, a blog, a page for signed-in people, and the files `init` writes.
- [`templates/panels`](./templates/panels): the app the [tutorial](https://nuxt-backend.dev/docs/start/tutorial) builds, and the [playground](https://nuxt-backend.dev/docs/start/playground). An idea and a photo become a comic strip.
- [`examples/advanced`](./examples/advanced): every customization in one app.

## Contributing

Clone the repository, then run `pnpm install`, `pnpm dev:prepare` and `pnpm dev`. `pnpm try` starts every feature on a local deployment with test accounts. [CONTRIBUTING.md](./CONTRIBUTING.md) has the rest, and [RELEASE.md](./RELEASE.md) the release steps.

## Security

Report a vulnerability in private, through [GitHub Security Advisories](https://github.com/qruto/nuxt-backend/security/advisories/new), never in a public issue. [SECURITY.md](./SECURITY.md) says what to expect.

## License

[MIT](./LICENSE)

<!-- Badges -->
[npm-version-src]: https://img.shields.io/npm/v/nuxt-backend/latest.svg?style=plastic&colorA=020420&colorB=00DC82
[npm-version-href]: https://npmjs.com/package/nuxt-backend

[npm-downloads-src]: https://img.shields.io/npm/dm/nuxt-backend.svg?style=plastic&colorA=020420&colorB=00DC82
[npm-downloads-href]: https://npm.chart.dev/nuxt-backend

[license-src]: https://img.shields.io/npm/l/nuxt-backend.svg?style=plastic&colorA=020420&colorB=00DC82
[license-href]: https://npmjs.com/package/nuxt-backend

[tests-src]: https://img.shields.io/github/actions/workflow/status/qruto/nuxt-backend/ci.yml?branch=main&style=plastic&colorA=020420&label=tests
[tests-href]: https://github.com/qruto/nuxt-backend/actions/workflows/ci.yml

[coverage-src]: https://img.shields.io/codecov/c/github/qruto/nuxt-backend?style=plastic&colorA=020420&label=coverage
[coverage-href]: https://codecov.io/gh/qruto/nuxt-backend

[nuxt-src]: https://img.shields.io/badge/Nuxt-020420?logo=nuxt&style=plastic
[nuxt-href]: https://nuxt.com

[convex-src]: https://img.shields.io/badge/Convex-020420?logo=convex&style=plastic
[convex-href]: https://convex.dev

[scorecard-src]: https://api.scorecard.dev/projects/github.com/qruto/nuxt-backend/badge
[scorecard-href]: https://scorecard.dev/viewer/?uri=github.com/qruto/nuxt-backend
