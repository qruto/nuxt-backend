---
title: Test your app
description: "Pick the test that fits your change, from functions in memory to the real app in a browser and a load test before launch."
kind: how-to
capability: tools
related:
  - /docs/test/functions
  - /docs/test/pages
  - /docs/test/e2e
navigation:
  title: Overview
  icon: i-pixelarticons-potion
---

Test a change at the lowest level that can catch the bug. Most tests need no deployment and no provider, and run in milliseconds. A few drive the real app on the providers' test modes.

## Pick the level

Find what you changed in the first column:

| You changed | Test it with | Needs |
|---|---|---|
| A query, a mutation or an action | [`convex-test`](/docs/test/functions), signed in as anyone | Nothing |
| A page or a component | [A mock backend](/docs/test/pages) in Vitest | Nothing |
| An email's words or language | [`renderEmail`](/docs/test/pages#test-your-emails) | Nothing |
| Sign-in, a purchase, a flow across pages | [Playwright](/docs/test/e2e) on a dev deployment | A Resend key and a billing sandbox token |
| Code style in `backend/` | [Convex's lint rules](/docs/test/ci#lint) | Nothing |
| Anything, before you merge it | [All of them in CI](/docs/test/ci) | The same two keys, for the browser tests |
| The busiest paths, before launch | [k6](/docs/test/e2e#load-test-before-launch) | A Convex project for the test |

One command runs the type check, your Vitest tests and the setup checks together, and says what it could not check: [`npx nuxt-backend check`](/docs/reference/cli#check). Run it before you call a change done.

Two more check what is not code: [`doctor`](/docs/test/doctor) finds what is missing or set wrong, and [`analyze`](/docs/test/doctor#see-what-is-inside-your-bundles) shows what is in your bundles.

## One Vitest config for both

Functions run in an edge runtime and pages in a Nuxt app, so each needs a Vitest project of its own. One file holds both, and `npx vitest run` runs them:

```ts [vitest.config.ts]
import { defineConfig } from 'vitest/config'
import { defineVitestProject } from '@nuxt/test-utils/config'
import { backendVitest } from 'nuxt-backend/test-utils'

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [backendVitest()],
        test: {
          name: 'backend',
          include: ['backend/**/*.test.ts'],
          environment: 'edge-runtime',
        },
      },
      await defineVitestProject({
        plugins: [backendVitest()],
        test: {
          name: 'app',
          include: ['test/app/**/*.test.ts'],
          environment: 'nuxt',
          environmentOptions: { nuxt: { domEnvironment: 'happy-dom' } },
        },
      }),
    ],
  },
})
```

Install what both need:

```bash
npm install -D vitest convex-test @edge-runtime/vm @nuxt/test-utils @vue/test-utils happy-dom
```

Playwright has its own config, and runs with `npx playwright test`.

## Good to know

- **Why most tests call no provider.** A test that calls one is slow, needs a key, and can fail for reasons outside your code. Only the browser tests do it, and test mode keeps them from sending real mail or taking real money.
- **The test helpers are experimental** ([Stability](/docs/operate/releases/stability#the-experimental-tier)). They follow the sign-in and billing flows, which may still change.

## Related

- [Test backend functions](/docs/test/functions): start here.
- [Develop on real sandboxes](/docs/test/sandboxes): the providers' test modes.
- [Check every change in CI](/docs/test/ci): the workflow file.
