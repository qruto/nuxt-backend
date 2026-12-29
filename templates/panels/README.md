# Panels

A comic-strip maker built on [`nuxt-backend`](https://nuxt-backend.dev). People sign in with a code
or a passkey, buy credits, add a photo, and turn an idea into a three-panel strip a model draws.
They hear when it is ready, by email and in the app, and share it by a link anyone can open.

Panels is the app the [tutorial](https://nuxt-backend.dev/docs/start/tutorial) builds, part by
part, and the app the public demo runs in sandbox mode. It uses only the package's public APIs.

## Create it

```bash
npm create nuxt@latest my-panels -- -t gh:qruto/nuxt-backend/templates/panels
cd my-panels
npx nuxt-backend dev --anonymous
```

`--anonymous` runs the deployment on your machine, with no account. Open `/login` and sign in: with
no email provider connected yet, the code prints in the terminal. With pnpm, `.pnpmfile.mjs`
answers pnpm's build-script question and makes the backend components resolvable for Convex; npm,
Yarn and Bun ignore it.

## What is where

| File | What it does | Tutorial part |
|---|---|---|
| `backend/schema.ts` | The `strips` table, one row per strip, per workspace | 1 |
| `backend/strips.ts` | The strip functions: list, create, the photo, the drawing job, the share page | 1, 3, 4, 5 |
| `backend/billing.catalog.ts` | The credit meter, the Free and Studio plans, two packs, the trial and the discounts | 2 |
| `backend/billing.generated.ts` | Each product's id at the provider, as `billing sync` writes it | 2 |
| `backend/backend.ts` | The one `defineBackend` call: billing (part 2), checked photo uploads and share links (3, 5), moderation, content credentials and the Reports tab (3, 4), the brand of every email and the "strip ready" notification (5), and the public demo's accounts, generated sandbox addresses only | 2, 3, 4, 5 |
| `backend/jobs.ts` | The generation queue, with a head start for Studio | 4 |
| `presence` in `backend/backend.ts`, `backend/presence.ts`, `app/components/StripViewers.vue` | Who else in the workspace has a strip open | 5 |
| `app/pages/strips/` | The list of strips, and one strip as it draws | 1, 3, 4, 5 |
| `app/pages/s/[token].vue` | A shared strip, for anyone with the link | 5 |
| `strips.remove` in `backend/strips.ts`, `app/components/DeleteStrip.vue` | Deleting a strip with its files, for its author and the workspace's owners and administrators | 5 |
| `strips.find` in `backend/strips.ts` | Finding a strip by the words of its idea | |
| `backend/activation.ts` | The first steps of a new account, above the list of strips | |
| `flags` in `backend/backend.ts` | Three more ideas to start a strip from, behind a flag the admin console turns on | |
| `app/pages/contact.vue` | The contact form; its messages are in the admin console's Inbox tab. In production it needs `PROTECTION_PROOF_SECRET`, and refuses every message without it | |
| `app/pages/index.vue` | The landing page, with the launch offer as a campaign link to the pricing page | |
| `saveOffers` in `backend/backend.ts` | What someone who cancels Studio is offered, by the reason they give | |
| `referrals` in `backend/backend.ts`, `app/pages/invite-friends.vue` | A link that brings friends, and what each side gets | |
| `backend/routes.ts` | Panels' own paths, for the links the backend writes and for sign-in | |
| `backend/demo.ts`, `backend/crons.ts`, `app/pages/admin/demo.vue` | The public demo: canned ideas, the nightly reset, the admin tab that draws them | |
| `backend/strips.test.ts`, `test/app/`, `e2e/` | The backend, page and browser tests | 6 |

Every other file in `backend/` is what `npx nuxt-backend init` writes.

## Connect services

Each part of the tutorial names the account it needs, and each has a free tier or a sandbox. Copy
the names you need from `.env.example` into `.env.local`, then push them:

```bash
npx nuxt-backend env push
npx nuxt-backend billing sync   # the credit catalog, on Polar's sandbox
npx nuxt-backend email sync     # the email topics and the webhook
```

`npx nuxt-backend doctor` checks the whole setup and says what is missing.

### Sell through Stripe, Dodo or Creem

Panels sells through Polar until `BILLING_PROVIDER` names another merchant of record. To try one:

1. Set `BILLING_PROVIDER` (`stripe`, `dodo` or `creem`), `BILLING_ACCESS_TOKEN` (its test-mode secret key) and `BILLING_WEBHOOK_SECRET` in `.env.local`, then `npx nuxt-backend env push`.
2. Run `npx nuxt-backend billing sync`: it creates Studio (a monthly and a yearly price) and the two packs in the provider's test mode, and writes their ids to `backend/billing.generated.ts`.
3. Point the provider's webhook at `https://<your deployment>.convex.site/billing/events`, with the events [the merchants page](https://nuxt-backend.dev/docs/build/billing/providers#the-webhook) lists.

Plans, packs, credits, the plan's head start, checkout and the portal then run on that provider. Gifts, discounts and the admin console's Revenue view are Polar's alone: on another provider they refuse as `unavailable`. So the launch offer and the offers to someone who cancels don't show there, and an invited friend gets no discount; the one who invited them still gets their credits.

## Test

```bash
npx vitest run                  # the backend and page tests, with no deployment
npx playwright test             # the paid path, against `npx nuxt-backend dev`
```

The browser run signs in with a code from the dev inbox and pays with Polar's test card, so it
needs the sandboxes above.

## Deploy

```bash
npx nuxt-backend deploy --sandbox
```

`--sandbox` runs the production deployment as a demo: every provider stays in its test mode, and
nobody is charged or mailed for real. There Panels holds itself to a public demo (`backend/demo.ts`):
accounts use generated sandbox addresses (`delivered+<label>@resend.dev`, `backend/backend.ts`); strips start from canned ideas, copied for free once an administrator draws them from the admin
console's Demo tab; an idea of one's own needs a passkey sign-in; share links are off; strips older
than a day go each night; and `spendLimit` under the `ai` key in `backend/backend.ts` pauses AI for the rest of a costly day.
[Deploy a demo or staging app](https://nuxt-backend.dev/docs/ship/deploy/previews#deploy-a-demo-or-staging-app) lists the limits
a public demo needs. Deploy without `--sandbox`, on a project of its own, when you are ready to
charge real customers.
