---
title: How your app is protected
description: "See which threats the package guards against by default, where each check runs, and what production still needs from you."
kind: concept
capability: hosting
related:
  - /docs/ship
  - /docs/ship/security/access
  - /docs/ship/security/guarantees
navigation:
  title: Overview
  icon: i-pixelarticons-shield
---

The package guards every part it adds to your app that an outsider can reach. The checks are on from the start, except the bot check, which you [set up](/docs/build/auth/sign-in/bots). This page shows what stops each threat, and what production still needs from you.

| Threat | What stops it | More |
|---|---|---|
| A script injected into a page | A content security policy with a nonce and Trusted Types | [Below](#content-security-policy) |
| Someone reading or changing another person's data | Every function has one access level, checked on the server on each call | [Access](/docs/ship/security/access) |
| Guessing or phishing a sign-in code | Codes that work only in the browser that asked, three guesses each, and limits per address | [Sign-in](/docs/ship/security/access#sign-in) |
| Bots signing up, or sending codes to strangers | A bot check before a code is sent | [Stop bots](/docs/build/auth/sign-in/bots) |
| A stolen or forgotten session | A fresh sign-in before anything lasting, such as deleting the account | [Sessions](/docs/ship/security/access#sessions) |
| A forged or repeated webhook | The signature is checked first, and each delivery runs once | [Webhooks](/docs/ship/security/webhooks) |
| A customer's webhook address that leads into a private network | Only public `https` addresses are called, checked again before every request | [Addresses](/docs/build/data/api/webhooks#which-addresses-work) |
| A browser choosing its own price, plan or account | The server decides all three. What the browser sends is a hint. | [Checkout](/docs/build/billing/subscriptions/checkout#what-the-server-decides) |
| Scripted abuse of an endpoint | Rate limits on sign-in, invitations, AI calls and every write | [Rate limits](/docs/ship/security/rate-limits) |
| A leaked secret | A rotation that signs nobody out | [Rotate secrets](/docs/ship/security/secrets) |
| A poisoned dependency | An install cooldown, scripts allowed by name, reviewed agent files | [Supply chain](/docs/ship/security/supply-chain) |

[Guarantees](/docs/ship/security/guarantees) lists the promises that tests hold before every release, and [Surface](/docs/ship/security/access#what-an-outsider-can-reach) lists everything an outsider can reach.

## Where the checks run

The browser is never trusted. Your Nuxt app renders pages and forwards sign-in, and your Convex deployment decides everything: who is calling, what they may read, what they pay and how often they may ask. A page guard or a `<Gate>` hides what someone can't use. The function behind it is what refuses them.

Three things reach the deployment from outside: your app and its visitors, the billing and email providers, and you, with the Convex CLI and dashboard. The first two are checked on every request. The third is trusted, so guard it like production itself.

## Content Security Policy

The module installs [`nuxt-security`](https://nuxt-security.vercel.app), which sends the security headers on every page. The package adds only what your app needs to its policy:

| When | What joins the policy |
|---|---|
| Always | The origins of the deployment the server starts with, in `connect-src` (in production), `img-src` and `media-src` |
| A [bot check](/docs/build/auth/sign-in/bots) with a site key | `https://challenges.cloudflare.com`, in `script-src` and `frame-src` |
| [Nuxt Content](https://content.nuxt.com) is installed | `'wasm-unsafe-eval'` in `script-src`. It allows WebAssembly, never `eval()`. |
| `heic-to` is installed, for [phone photos](/docs/build/data/files/checked-uploads#prepare-phone-photos) | `blob:` in `worker-src` |
| `STORAGE_ENDPOINT` is set on the app's hosting, for [large files](/docs/build/data/files/large-files) | The bucket's origin, in `connect-src`, `img-src` and `media-src` |
| Browser errors go [straight to your monitoring service](/docs/operate/monitoring#customize-the-sdk) | That service's origin, in `connect-src` |

Add your own origins under the `security` key. They join the list above:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['nuxt-backend'],
  security: {
    headers: {
      contentSecurityPolicy: {
        'connect-src': ['\'self\'', 'https://analytics.example.com'],
      },
    },
  },
})
```

::warning
A route rule that sets a directive replaces it for those paths. It doesn't add to it. A `connect-src` of your own on one route loses the deployment's origins there, so list them in it.
::

### Scripts

`nuxt-security` puts a nonce, a random value made for each page, on every script and style the server renders. The policy trusts only those and what they load. A production build also requires [Trusted Types](https://developer.mozilla.org/en-US/docs/Web/API/Trusted_Types_API): a string can't reach a place that runs it as a script unless a named policy passed it. The package names three: `vue`, `nuxt-backend` and a narrow `default`, which passes plain text, JSON and scripts from your own origin.

A library that writes HTML or scripts itself, such as a rich-text editor, needs its own policy on the list:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  security: {
    headers: {
      contentSecurityPolicy: {
        'trusted-types': ['vue', 'nuxt-backend', 'default', 'my-editor'],
        // or turn the requirement off: 'require-trusted-types-for': false,
      },
    },
  },
})
```

### Pages rendered at build time

A page with a `prerender: true` rule, or any page of `nuxt generate`, is written once and answers no request, so it can have no nonce. Its policy trusts the scripts in the page by their hash, your app's own files, and each host that your `script-src` names. So if such a page loads a script from another site, name its host:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  security: {
    headers: {
      contentSecurityPolicy: {
        'script-src': ['\'self\'', 'https:', '\'unsafe-inline\'', '\'strict-dynamic\'', '\'nonce-{{nonce}}\'', 'https://js.example.com'],
      },
    },
  },
})
```

Write the whole list, because yours replaces the default one. On these pages the package leaves out `https:`, which would let in a script from any site, and `'strict-dynamic'`, with which Chrome can refuse your own files. Visitors keep the policy of the page they came in on, so name the host even if only a later page needs it.

### The package's own script

The package adds one inline script of its own. It reloads the page once when a file of the app is missing after a deploy ([`chunkRecovery`](/docs/reference/configuration/module-options#options)). It has the page's nonce, so the policy needs nothing for it.

### Console output

A production build keeps the `console` calls of your app. The `removeLoggers` option of `nuxt-security` doesn't work with Vite 8, so the package turns it off. To take them out of the browser's code, ask Vite:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  vite: {
    build: { rolldownOptions: { output: { minify: { compress: { dropConsole: true } } } } },
  },
})
```

This takes out `console.error` too.

### In development

`nuxt dev` turns four protections off, because they break a local page: Trusted Types, the request limiter of `nuxt-security`, `upgrade-insecure-requests` and HSTS, the header that keeps browsers on HTTPS. A production build keeps all four, with one exception, `upgrade-insecure-requests`: on `localhost`, where `nuxt preview` opens the app, Safari would look for every file of a page on HTTPS. So a page rendered on request leaves the rule out there, and a page the build writes never has it. On an HTTPS page, a browser without the rule still loads an `<img src>`, sound and video over HTTPS, and blocks what else is named over HTTP.

A value you set for the last three is for production. To try one locally, set it under `$development`:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  security: { rateLimiter: { tokensPerInterval: 5000, interval: 300_000 } },
  $development: {
    security: { rateLimiter: { tokensPerInterval: 50, interval: 60_000 } },
  },
})
```

### Turn it off

- `convex: { security: false }` leaves your deployment's origins out of the policy, so you list them yourself.
- `security: false` turns every header off. It isn't recommended. If you then send a policy of your own, allow the recovery script with a nonce, or set `backend: { chunkRecovery: false }`.

## The request limit

The server answers one address 2,000 times in five minutes, then says `429 Too Many Requests` until the five minutes are over. It counts pages, API routes and the sign-in calls your app forwards. The limit slows a script down. It is generous, because everyone in one office shares an address.

Change it, or turn it off when your host or a firewall does this job:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  security: {
    rateLimiter: { tokensPerInterval: 5000, interval: 300_000 },
    // or: rateLimiter: false,
  },
})
```

Each server process keeps its own count, so on a serverless host the real limit is higher. The limits that protect money, email and data are [counted in your deployment](/docs/ship/security/rate-limits), once for all processes.

## Browser features

A page may go fullscreen, so a video's fullscreen button works. The camera, the microphone, the location and screen sharing are off for every page. Turn one on under `permissionsPolicy`:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  security: {
    headers: {
      permissionsPolicy: {
        camera: ['self'],
        // A video from another site, in an <iframe> with allow="fullscreen".
        fullscreen: ['self', '"https://www.youtube-nocookie.com"'],
      },
    },
  },
})
```

## What other sites may load

Other sites can't embed what your app serves (`Cross-Origin-Resource-Policy: same-origin`). Two things are meant for them, so they get `cross-origin`: the preview images of [nuxt-og-image](https://nuxtseo.com/og-image) under `/_og/**`, and your brand's logo when the app serves it, because emails show it. A header of your own for the same path wins.

## Origins in development

`SITE_URL` is the only origin that may sign in, and the only one a checkout or the billing portal returns to. Add others for billing with `billing.trustedOrigins` in `defineBackend`.

A deployment with `BACKEND_ENVIRONMENT=development` also trusts this machine: `localhost`, `127.0.0.1` and `[::1]` on any port, and any `.localhost` name over `https`. No other environment does.

## What this means for you

- **Give production its own secrets.** It needs its own `AUTH_SECRET`, `SITE_URL` on your HTTPS domain, `BACKEND_ENVIRONMENT=production`, the webhook secrets and a bot check. `npx nuxt-backend doctor --prod` checks each one ([Prepare for launch](/docs/ship#prepare-for-launch)).
- **Build your functions with `user`, `member` and `admin`.** They follow the rules on this page. A plain Convex `query` or `mutation` checks nothing ([Protect backend functions](/docs/build/auth/access#protect-backend-functions)).
- **Filter what you return.** A builder checks who is calling, not which rows you send back.
- **Guard the dashboards.** Whoever can read the deployment's data can use every session in it. Keep the Convex dashboard, the deploy keys and the providers' dashboards to the people who run production.
- **Guard what you install.** The package can't vet your other dependencies ([Secure your supply chain](/docs/ship/security/supply-chain)).

## Reporting a vulnerability

Report it privately through [GitHub Security Advisories](https://github.com/qruto/nuxt-backend/security/advisories/new), never in a public issue. The repository's [SECURITY.md](https://github.com/qruto/nuxt-backend/blob/main/SECURITY.md) says what to include and what happens next.
