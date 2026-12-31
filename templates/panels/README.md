# Panels

A comic-strip maker built on [`nuxt-backend`](https://nuxt-backend.dev). People sign in with a code
or a passkey, buy credits, add a photo, and turn an idea into a three-panel strip a model draws.
They hear when it is ready, by email and in the app, and share it by a link anyone can open.

Panels is the app the [tutorial](https://nuxt-backend.dev/docs/start/tutorial) builds, part by
part, and the [playground](https://nuxt-backend.dev/docs/start/playground) you run on your own
machine to try the package. It uses only the package's public APIs.

## Run it

```bash
pnpm create nuxt@latest my-panels -t gh:qruto/nuxt-backend/templates/panels
cd my-panels
pnpm exec nuxt-backend dev --anonymous
```

With npm, the first line is `npm create nuxt@latest my-panels -- -t gh:qruto/nuxt-backend/templates/panels`,
and `npx` takes the place of `pnpm exec` here and below.

`--anonymous` runs the backend on your machine, with no account. Leave it running, and add the sample
data from a second terminal:

```bash
pnpm run sample
```

Open <http://localhost:3000/login>, choose **Continue with email code**, and enter
`delivered+owner@resend.dev`. The code is in the first terminal, at the end of the line with
`auth.otp_echo`. `pnpm run sample` lists the other people you can sign in as.

Without an AI key, prepared captions and pictures stand in for the models, on your machine only
(`backend/sampleModels.ts`). Everything around them is real: the queue, the credits, the
notification.

With pnpm, `.pnpmfile.mjs`
answers pnpm's build-script question and makes the backend components resolvable for Convex; npm,
Yarn and Bun ignore it.

## What is where

| File | What it does | Tutorial part |
|---|---|---|
| `backend/schema.ts` | The `strips` table, one row per strip, per workspace | 1 |
| `backend/strips.ts` | The strip functions: list, create, the photo, the drawing job, the share page | 1, 3, 4, 5 |
| `backend/billing.catalog.ts` | The credit meter, the Free and Studio plans, two packs, the trial and the discounts | 2 |
| `backend/billing.generated.ts` | Each product's id at the provider, as `billing sync` writes it | 2 |
| `backend/backend.ts` | The one `defineBackend` call: billing (part 2), checked photo uploads and share links (3, 5), moderation, content credentials and the Reports tab (3, 4), the brand of every email and the "strip ready" notification (5) | 2, 3, 4, 5 |
| `backend/jobs.ts` | The generation queue, with a head start for Studio | 4 |
| `presence` in `backend/backend.ts`, `backend/presence.ts`, `app/components/StripViewers.vue` | Who else in the workspace has a strip open | 5 |
| `app/pages/strips/` | The list of strips, and one strip as it draws | 1, 3, 4, 5 |
| `app/pages/s/[token].vue` | A shared strip, for anyone with the link | 5 |
| `strips.remove` in `backend/strips.ts`, `app/components/DeleteStrip.vue` | Deleting a strip with its files, for its author and the workspace's owners and administrators | 5 |
| `strips.find` in `backend/strips.ts` | Finding a strip by the words of its idea | |
| `backend/v1.ts`, `permissions` in `backend/backend.ts` | What a workspace's own programs can do with an API key, at `/api/v1`: read its strips, and have one drawn | |
| `webhooks` in `backend/backend.ts` | What a workspace's other systems hear about, at the addresses it adds under Settings: a strip is ready, or someone deleted one | |
| `backend/activation.ts` | The first steps of a new account, above the list of strips | |
| `flags` in `backend/backend.ts` | Three more ideas to start a strip from, behind a flag the admin console turns on | |
| `app/pages/contact.vue` | The contact form; its messages are in the admin console's Inbox tab. In production it needs `PROTECTION_PROOF_SECRET`, and refuses every message without it | |
| `app/pages/index.vue` | The landing page, with the launch offer as a campaign link to the pricing page | |
| `saveOffers` in `backend/backend.ts` | What someone who cancels Studio is offered, by the reason they give | |
| `referrals` in `backend/backend.ts`, `app/pages/invite-friends.vue` | A link that brings friends, and what each side gets | |
| `backend/routes.ts` | Panels' own paths, for the links the backend writes and for sign-in | |
| `app/pages/writers-room.vue`, `app/components/Room*.vue` | The writers' room, a page of four parts | |
| `backend/helper.ts` | The story helper: a chat on Convex's Agent component that streams its answers and reads your notes | |
| `backend/library.ts` | The notes, which the helper searches by meaning. The plan says how many a workspace keeps | |
| `backend/script.ts` | A script written out word by word, over HTTP | |
| `backend/votes.ts` | A public vote many people can press at once | |
| `backend/sample.ts`, `backend/samplePeople.ts` | The sample data. Yours to change, or to delete | |
| `backend/sampleModels.ts`, `backend/local.ts` | The prepared models, and the check that keeps them and the sample data on your machine | |
| `backend/strips.test.ts`, `test/app/`, `e2e/` | The backend, page and browser tests | 6 |

Every other file in `backend/` is what `pnpm exec nuxt-backend init` writes.

## Connect your own accounts

Panels runs without any of these. Add the ones you want to try to `.env.local`, in any order:

```bash
# Paying, with test cards: https://sandbox.polar.sh/start, Settings, Developers, New Token, every scope
BILLING_ACCESS_TOKEN=
# Email, to test addresses only: https://resend.com/api-keys, Full access
EMAIL_API_KEY=
# Real drawings, which cost a few cents each: https://vercel.com/ai-gateway, API Keys
AI_GATEWAY_API_KEY=
```

Then send them to your backend, and see what works:

```bash
pnpm exec nuxt-backend env push
pnpm exec nuxt-backend billing sync   # after BILLING_ACCESS_TOKEN: makes the plans and packs in your sandbox
pnpm exec nuxt-backend doctor         # what is connected, and what is missing
```

Pay with the card `4242 4242 4242 4242`, any date in the future and any CVC. Once email is connected,
sign in with a test address such as `delivered+owner@resend.dev`: your own is refused.
[Run the playground](https://nuxt-backend.dev/docs/start/playground) has each step.

### Sell through Stripe, Dodo or Creem

Panels sells through Polar until `BILLING_PROVIDER` names another merchant of record. To try one:

1. Set `BILLING_PROVIDER` (`stripe`, `dodo` or `creem`), `BILLING_ACCESS_TOKEN` (its test-mode secret key) and `BILLING_WEBHOOK_SECRET` in `.env.local`, then `pnpm exec nuxt-backend env push`.
2. Run `pnpm exec nuxt-backend billing sync`: it creates Studio (a monthly and a yearly price) and the two packs in the provider's test mode, and writes their ids to `backend/billing.generated.ts`.
3. Point the provider's webhook at `https://<your deployment>.convex.site/billing/events`, with the events [the merchants page](https://nuxt-backend.dev/docs/build/billing/providers#the-webhook) lists.

Plans, packs, credits, the plan's head start, checkout and the portal then run on that provider. Gifts, discounts and the admin console's Revenue view are Polar's alone: on another provider they refuse as `unavailable`. So the launch offer and the offers to someone who cancels don't show there, and an invited friend gets no discount; the one who invited them still gets their credits.

## Test

```bash
pnpm exec vitest run              # the backend and page tests, with no deployment
pnpm exec playwright test         # the paid path, against `pnpm exec nuxt-backend dev`
```

The browser run signs in with a code from the dev inbox and pays with Polar's test card, so it
needs the sandboxes above.

## Deploy

```bash
pnpm exec nuxt-backend deploy --sandbox
```

`--sandbox` runs the production deployment as a demo: every provider stays in its test mode, and
nobody is charged or mailed for real. `spendLimit` under the `ai` key in `backend/backend.ts` pauses
AI for the rest of a costly day. Before you give strangers the address, read
[Deploy a demo or staging app](https://nuxt-backend.dev/docs/ship/deploy/previews#deploy-a-demo-or-staging-app). Deploy without `--sandbox`, on a project of its own, when you are ready to
charge real customers.
