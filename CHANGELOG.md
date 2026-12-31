# Changelog

## v0.8.0

[compare changes](https://github.com/qruto/nuxt-backend/compare/v0.7.2...v0.8.0)

This release makes sign-in, billing and email stricter and the package smaller. Coming from 0.7, start with [the table on the Upgrade page](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#from-07-to-08): it names the sections that concern your app. Try the release on a preview first, because production can't go back to 0.7 once it has run 0.8.

**Still on 0.6? Install 0.7.2 first.** 0.8 can't take an app from 0.6, and its data would lose credits and gifted plans. [The Upgrade page](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#from-06-or-earlier) has the order.

- **Plan changes are fair both ways.** A cheaper plan starts when the paid period ends. A bigger one adds the difference in credits for the time that is left.
- **EU buyers can withdraw from a credit pack.** They pay for the credits they used, and the rest is refunded.
- **A plan can ask before it starts.** `billing.planConsent: true` shows EU buyers an unticked box at checkout. Who agrees and withdraws later pays a share for what they used, and the refund proposed to your team follows that answer.
- **Your team hears about a plan to refund.** `lifecycle.withdrawal` takes `{ notify }`: an email with what was paid, what was used and the last day. You still send the refund yourself.
- **Stripe sells in every currency you price**, and runs your catalog's promotions.
- **Your team hears about reports.** `admin.reports.notify` emails them, and `holdFor` hides the gravest content before a person looks.
- **"Confirm it's you" works with an authenticator app.** In 0.7 the emailed code alone signed the person out.
- **See a rate limit before you hit it.** `useRateLimit('sendMessage')` says how much is left and counts the wait down.
- **Fewer names to choose from.** Your app auto-imports the composables you call. The 36 that hold one packaged component's logic come from `#backend/headless`.
- **Streaming AI text costs fewer calls.** The package keeps the text itself. The component it replaces ran every minute, about 43,800 function calls a month, on every app that streams.
- **A signed-out device is refused on its next call**, not when its token runs out.
- **New documentation and a new website**, on fewer pages.

### Breaking changes

**Billing**

- **[A cheaper plan](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-cheaper-plan-starts-when-the-paid-period-ends)** starts at the end of the paid period. `changePlan` takes no `proration`, and server code says `atPeriodEnd: true` to make any change wait.
- **[Credit packs](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#credit-packs-can-be-withdrawn-from)** have a new consent text, and `getWithdrawal` answers `periods`, a list.
- **[A withdrawn plan's credits](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-withdrawn-plans-credits-leave-at-once)** leave the balance at once, those that roll over too. Credits from packs stay.
- **[On Stripe](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#stripe-sells-in-every-currency-you-price-and-takes-your-promotions)**, run `billing sync` before you deploy.
- **[A Stripe or Creem key](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-stripe-or-creem-key-has-to-match-where-billing-runs)** of the other mode is refused.
- **[On Dodo and Creem](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#on-dodo-and-creem-a-customer-belongs-to-a-confirmed-address)** the portal opens only for a confirmed address.
- **[The billing portal](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#the-billing-portal-opens-in-the-same-tab)** opens in the same tab from `useBillingPortalLink()`, as it already did from `<BillingPortalLink>`. Its link back leads to the page the person came from, now with `useBilling().portal()` too. If your app has a second address, add it to `billing.trustedOrigins`: from any other, opening the portal is refused, as a checkout already is.
- **[Receiving a gift](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#receiving-a-gift-opens-no-checkout)** opens no checkout, so `claim()` takes no `successUrl` and answers less.
- **[A spend of credits](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-spend-of-credits-keeps-its-metadata-and-its-time)** keeps its `metadata`, which now has limits, and throws when it names no `meter`.

**Accounts**

- **[A "Confirm it's you" dialog of your own](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#confirming-its-you-asks-for-the-authenticator-apps-code)** has a third step, `two-factor`.
- **[`acceptInvitation(id)`](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#accepting-an-invitation-switches-workspaces-only-when-asked)** switches workspaces only with `{ activate: true }`.
- **[An account made with a password](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#an-account-made-with-a-password-confirms-its-address)** confirms its address first.
- **[Early access and invite only](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-closed-app-admits-fewer-people-by-themselves)** admit fewer people by themselves.
- **[Administrators](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#administrators-use-a-passkey-on-a-preview-with-a-public-inbox)** need a passkey on a preview with a public inbox.
- **[A workspace's slug](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-workspaces-slug-has-one-form-and-stays-its-own)** has one form, and is never handed to another workspace.

**AI and content**

- **[Chat replies](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-chats-reply-can-take-4000-tokens-and-vercels-gateway-checks-images)** can take 4,000 tokens where you set no `maxOutputTokens`. It was 1,000.
- **[Prompt caching](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#tokens-written-to-a-prompt-cache-are-charged)** is charged, and [a canceled job](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-canceled-job-pays-for-what-it-made) with `charge: 'output'` pays for what it made.
- **[A job](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-job-carries-64-kib-of-arguments)** takes 64 KiB of arguments at most.
- **[An AI stream](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#an-ai-stream-needs-no-component-of-its-own)** needs no `@convex-dev/persistent-text-streaming`. If you own `convex.config.ts` or `http.ts`, change a few lines. Let running answers finish before you deploy.
- **[A stream's text](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#an-ai-streams-text-is-kept-for-30-days)** is deleted after 30 days, and 0.8 can't read the text 0.7 saved. Copy the answers you want to keep before 0.8 first runs on a deployment.
- **[Your content policy](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-content-check-follows-your-policy-for-every-provider)** counts for every image provider.
- **[A generated SVG](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-generated-svg-is-stored-as-a-download)** is stored as a download.
- **[Copies of a reported intimate image](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#you-choose-when-an-intimate-images-copies-are-deleted)** are deleted only when an administrator asks.

**Email and data**

- **[The `creditsLow` and `checkoutAbandoned` emails](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#two-lifecycle-emails-name-what-starts-them)** each need the option that starts them. Without it the deploy fails and names the option. In 0.7 the email was silently never sent.
- **[A cached page](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-cached-page-and-a-changed-query-start-empty)** renders signed out, and `useAsyncQuery` has no `data` until its new arguments have an answer. Both come with `nuxt-convex-module` 0.17.1.
- **[A finished run of an email series](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#an-email-series-finished-runs-are-removed)** is removed within a day.
- **[A picture in a received email](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-picture-inside-a-received-email-is-a-reference)** is a `cid:` reference.
- **[A retention rule's time](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-retention-rules-time-is-a-number)** has to be a number.

**Tools**

- **[The CLI](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-command-writes-production-only-with---prod)** writes to production only with `--prod`.
- **[Component composables](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-components-own-composable-is-imported-from-backendheadless)** are imported from `#backend/headless`. Your type check names each file.
- **[`useRateLimit`](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#useratelimit-is-the-packages-own)** is the package's own.
- **[Tests](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-session-that-was-ended-is-refused-at-once)** sign in with `asUser(t)`, not `t.withIdentity`.
- **[Nuxt DevTools 4](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#the-backend-tab-needs-nuxt-devtools-4)** shows the Backend tab. DevTools 3 doesn't.
- **[Servers on Bun or Deno](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#a-bun-or-deno-server-names-the-header-with-the-visitors-address)** name the header with the visitor's address.
- **[The move from 0.6 is gone](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md#the-last-of-the-move-from-06-is-gone)**, and with it two fields of `upgrade --json` and four of `Gift`.

### Security

Update soon if you use one of these.

- **Sessions**: an administrator's visit to an account ends at a fixed time, and when that administrator loses the role. Administrator session lists no longer contain session tokens.
- **Administrator updates** can't write fields that belong to a sign-in plugin, such as a recovery code's, or change how another administrator signs in.
- **Sign-in codes**: every spelling of an address counts towards one limit, and a code can't be spent twice.
- **Billing people one by one on Polar** (`billTo: 'user'`): each account has a customer of its own, at its own address.
- **Commands**: a production deploy key is refused in `npx nuxt-backend dev`, and `billing sync --prod` never takes development's key from `.env.local`. A flag written before the command is refused: `--dry-run deploy` used to deploy.
- **Optional storage**: what a person declines in one browser stops in every browser they are signed in to.
- **Traces, error reports and session replays** leave out visitors' addresses and the tokens in links.

### Good to know

- **Creem** refuses a plan change during a trial, or while a discount is on the subscription. The app now says so, where it said "try again shortly". `refundOrder` takes an order's full price as `amount`, the gift form is hidden because Creem sells no gifts, and `doctor` no longer reports a change between monthly and yearly.
- **Creem's "Resubscribe" button** starts a plan as your checkout does. Its page asks for no consent, so the order carries none.
- **A switch that can't be paid changes nothing**, and the page says so. On Polar, a switch that ends a trial is charged in the same call. On Dodo, the settings say that the plan starts once its payment goes through.
- **A switch in a trial that has just ended** is refused with the reason `trial_ended`, and charges nothing. The page then shows what the switch costs now.
- **A plan your catalog doesn't name** shows as "Unknown plan", and people can switch from it or cancel it.
- **A yearly plan that grants credits each month** says "/ month" beside them. A price's `credits` has `interval` for a page of your own.
- **A refund's notice** names what that refund gave back, where a second partial refund showed the order's total so far. So does `amount` of the activity entry `billing.order_refunded`: read the running total from the order's `refundedAmount`.
- **Two checkouts paid side by side** start one plan. The second is canceled and refunded in full. So is a plan taken again in Creem's portal beside a running one.
- **A used-up discount on Polar** is refused when the checkout opens, so the buyer gets the regular price.
- **AI jobs report a low balance.** A job's charge now sends the `creditsLow` email and runs the credit hooks, as every other metered call does.
- **After "Confirm it's you"**, the action the person started finishes by itself.
- **Prices stay on the page** while a new currency or promotion loads.
- **Notifications**: the bell shows its unread count again, and the panel fits a phone.
- **Error reports on Vercel**: with Sentry on, each report from a browser kept a function open until its time limit. Now the request ends with the answer. A `sentry.server.config.ts` of your own needs [one option](https://nuxt-backend.dev/docs/operate/monitoring#customize-the-sdk) for it.
- **A label of your own** keeps the spaces at its edges, as in vue-i18n: `' a month'` used to lose the first one.
- **Two theme tokens**, `--bk-background-accent` and `--bk-background-control`, set the faces of buttons.
- **[Panels](https://nuxt-backend.dev/playground)**, the example app, has a writers' room with a streamed chat, document search and a public vote. Its template can open in launch phases.
- **Images are checked on the Vercel AI Gateway too**, with no setting to add.
- **`doctor`** names a billing delivery nobody could read, and says what failed when a check stops.
- **`env rotate AUTH_SECRET`**: sign-in works right after it, and authenticator apps keep working once the old secret is retired.
- **The packaged colors** are more vivid on a light page. The Upgrade page has the old values.

## v0.7.2

[compare changes](https://github.com/qruto/nuxt-backend/compare/v0.7.1...v0.7.2)

This release fixes what turned up when a real app moved from 0.6 to 0.7. From 0.7.0 or 0.7.1 there are no name changes and no data migration: install it with `npm install nuxt-backend@0.7`, then push your backend as usual.

- **Moving from 0.6? Go straight to this version**, and follow [the Upgrade page](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#from-06-to-070): that move changes your code and your data. `billing resync` in 0.7.0 and 0.7.1 drops the credits 0.6 gave back as refunds or welcome credits, and an account that held nothing else ends up with none. This version keeps them. It can't restore a balance that an earlier resync already dropped: grant those credits again from your backup.
- **Calls through the Vercel AI Gateway work when Convex refuses its own.** On a team without the Convex AI Gateway, such as one on the Free plan, every photo was refused as unchecked. To check images there, name a classifier that reads them, such as Llama Guard 4, in `moderation.contentSafety`: the default one reads text only. On a local Convex deployment the gateway can't load your files, so photos are still refused there.
- **An upload that someone already kept is refused before its content check.** Before, a signed-in person who knew the id of another person's file could have your app pay for its check and read the verdict. They never saw the file itself.

### 🩹 Fixes

#### AI

- Make every model call work through the Vercel AI Gateway ([#411](https://github.com/qruto/nuxt-backend/pull/411))
- Name the right option and classifier in the image check guidance ([#414](https://github.com/qruto/nuxt-backend/pull/414))

#### Auth

- Wait for the page to hydrate before the first-run redirect ([#412](https://github.com/qruto/nuxt-backend/pull/412))

#### Billing

- Keep the credits 0.6 credited back when resync moves balances ([#413](https://github.com/qruto/nuxt-backend/pull/413))

#### Storage

- Refuse a kept file before the content check reads it ([#417](https://github.com/qruto/nuxt-backend/pull/417))

### ❤️ Contributors

- Slava Razum ([@slavarazum](https://github.com/slavarazum))

## v0.7.1

[compare changes](https://github.com/qruto/nuxt-backend/compare/v0.7.0...v0.7.1)

This release moves to `nuxt-convex-module` 0.17 and version 0.5 of the rate limiter. No name changes and no data migration. Install it with `npm install nuxt-backend@0.7`, then push your backend as usual.

Check two things in your own code:

- **Versions you list yourself.** If your `package.json` names `nuxt-convex-module` or `@convex-dev/rate-limiter`, raise them to `^0.17.0` and `^0.5.0`. The module's 0.17 also removes the auth names it deprecated in 0.15: [its release notes](https://github.com/qruto/nuxt-convex-module/releases/tag/v0.17.0) list the new ones.
- **Your own rate limits.** `backend.limits.limit` now throws when `count` is negative or not a finite number. To give capacity back, call `backend.limits.credit`.

### 🩹 Fixes

#### Deps

- Move to nuxt-convex-module 0.17 and the rate limiter 0.5 ([#407](https://github.com/qruto/nuxt-backend/pull/407))

### 🏡 Chore

#### Website

- Deploy only on purpose ([#406](https://github.com/qruto/nuxt-backend/pull/406))

### ❤️ Contributors

- Slava Razum ([@slavarazum](https://github.com/slavarazum))

## v0.7.0

[compare changes](https://github.com/qruto/nuxt-backend/compare/v0.6.0...v0.7.0)

You now set up the whole backend in one file. `backend/backend.ts` holds one call to `defineBackend`, with a key for each part you use, such as billing or email. Every function that comes with the package is `api.backend.<name>`, and you re-export none. There is less to learn: 19 import paths, and fewer than half the exports of 0.6.

Plans, orders and credits live in your own deployment, whether you sell through Polar, Stripe, Dodo or Creem. One catalog describes what you sell, and `npx nuxt-backend billing sync` creates it at the provider. Plan passes, trials without a card and free months for a referral work with all four. Credits need no provider at all. Stripe, Dodo and Creem are still experimental.

An app with no visitors makes about 11,700 function calls a month, where 0.6 made about 200,000. They count towards your Convex plan. Each component loads only its own styles, so the starter's home page loads about 6 kB of CSS instead of 16 (gzipped).

The package states [fifteen security guarantees](https://nuxt-backend.dev/docs/ship/security/guarantees), each with the automated tests that hold it. The commands answer `--json` in one shape, for scripts and coding agents.

### Breaking changes

Many names change, and no old one keeps working. Plan some time for the edits. The [Upgrade page](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#from-06-to-070) has the steps in order.

- **No way back.** Once production runs 0.7, it can't return to 0.6. Make a backup, and try it on a development deployment first.
- **[Convex 1.49 or later](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#the-package-requires-convex-149-and-the-workflow-component-moves-to-05).** Install both together: `npm install nuxt-backend@0.7 convex@latest`.
- **[Setup](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#one-file-backendts-wires-the-backend).** The options of every `setup…` call move into `defineBackend`, and callbacks move under its `hooks` key. `npx nuxt-backend upgrade` writes the new files and lists those to delete.
- **[Durations](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#one-file-backendts-wires-the-backend).** Every option that takes one is in milliseconds. The length of a workspace invitation (`invitationExpiresIn`) and of a ban (`expiresIn`) were in seconds and keep their names, so change the number.
- **[Hooks](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#one-file-backendts-wires-the-backend).** `workspace:created` and `member:added` now also run for the workspace made at a first sign-in, and `member:removed` for a member who leaves. Check what yours do, such as sending a welcome email.
- **[Pages rendered at build time](https://nuxt-backend.dev/docs/ship/security#pages-rendered-at-build-time).** Does such a page load a script from another site, such as a payment form or a chat? Name its host in the `script-src` of your Content-Security-Policy, or the browser refuses it.
- **[Administrators](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#one-file-backendts-wires-the-backend).** You name them once, under `admin`. Everyone in `adminRoles` and `adminUserIds` now gets every administrator right, refunds and visits to an account included. Check those lists.
- **[Imports](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#nineteen-import-paths-one-per-domain).** One path for each part.
- **[Exports](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#exports-take-plainer-names-and-a-define-takes-the-thing-itself).** Many names are shorter, and durations are in milliseconds. What registers functions is now part of `backend`, such as `backend.ai.defineQueue`. `backend.email.segments`, `contacts` and `broadcasts` have types of their own instead of Resend's.
- **[Functions](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#every-function-is-apibackendname-named-for-what-it-does).** Packaged functions have new names. Yours use `user`, `member` and `admin`, and must declare what they return.
- **[Search](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#exports-take-plainer-names-and-a-define-takes-the-thing-itself).** `backend.search.define` refuses people who are signed out. 0.6 answered anyone, and `access: 'public'` keeps that. A search covers the whole table, so personal data needs a query of your own.
- **[Billing](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#billing-keeps-its-own-records-and-every-provider-runs-one-pipeline).** After the upgrade, run `npx nuxt-backend billing resync`, and for production add `--prod --yes`. It reads the plans and the paid orders back from the provider. Refunds made before the upgrade are not read back, and neither are one-time purchases on Stripe; the credits stay. Plan quotas count from zero. With Stripe, Dodo or Creem, move your product ids to `backend/billing.products.ts` and run `npx nuxt-backend billing sync` first, or your subscribers stay on products the app doesn't know.
- **[Features and limits](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#billing-keeps-its-own-records-and-every-provider-runs-one-pipeline)** come from the catalog in your deployed code. One you made or changed in Polar's dashboard no longer counts, so move it into the catalog.
- **[Creem](https://nuxt-backend.dev/docs/build/billing/providers/creem#what-differs)** (experimental): a change from a yearly price to a monthly one is refused, because Creem can't wait for the paid year to end. 0.6 switched at once, and the rest of the year was lost. People cancel, and subscribe again when the year is over.
- **[Polar webhook secrets](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#billing-keeps-its-own-records-and-every-provider-runs-one-pipeline).** A secret made before 2026-09-08 stops working: every Polar webhook is refused until you make a new one. Run `npx nuxt-backend env rotate BILLING_WEBHOOK_SECRET --prod --yes`, and once without the flags for your sandbox.
- **[Account deletions](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#from-06-to-070).** `npx nuxt-backend deploy` picks up the deletions people asked for on 0.6. If you deploy another way, run `npx nuxt-backend upgrade --prod --yes` right after, or those accounts are never erased.
- **[Composables](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#composables-take-their-subject-first-and-billing-reads-one-query).** The subject comes first, then one object of options. `useBilling` reads everything about a plan in one query. Its `subscription` is `null` on the free plan: read `isFree` or `plan` there.
- **[Components](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#components-say-what-happened-and-error-carries-the-failure).** Events say what has happened, such as `signed-in` where it was `success`, and `error` carries what failed.
- **[Credit packs](https://nuxt-backend.dev/docs/ship/compliance/subscriptions#digital-content-bought-once).** A buyer ticks a box first: the credits arrive at once, and the right to withdraw ends. Your own markup has to show the box, or turn it off with `billing.digitalConsent: false`.
- **[Bans](https://nuxt-backend.dev/docs/build/auth/admin#what-an-administrator-may-do).** The person gets an email with your reason and how to contest it. In 0.6 they never saw it, so write it for them. You can withhold it when they must not learn it.
- **[Commands](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#the-cli-prints-one-envelope-and-doctor-absorbs-status).** `doctor` replaces `status`, and `email inbox` replaces `inbox`. Check your scripts: the `--json` answers and some exit codes changed, a write to production needs `--yes`, `billing sync` takes `--prod` like the others, and in CI `doctor --fix` now also changes things at your providers.
- **[Settings](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#the-module-drops-auth-and-authroute-moves-into-pages).** The `auth` option is gone, and `authRoute` is now `pages.auth`. Rename `NUXT_PUBLIC_CONVEX_SITE_URL` to `NUXT_PUBLIC_BACKEND_SITE_URL`.

Gone, with what to use instead:

- **A/B experiments.** Keep the variant you chose, and switch it with a [plain flag](https://nuxt-backend.dev/docs/operate/flags). The upgrade deletes the results, so save what you need first.
- **Signing in with Convex Auth** (`auth: 'convex-auth'`). To stay on it, use the [`nuxt-convex-module`](https://github.com/qruto/nuxt-convex-module) package directly.
- **The service tools of the developer MCP server.** [The server](https://nuxt-backend.dev/docs/start/agents#the-developer-mcp-server) keeps the tools that know your project, such as `doctor` and `upgrade_plan`. For your data, use `npx convex mcp start`. For products and emails, use your providers' own servers.
- **Polar's license keys, downloads and repository access.** Manage them at Polar.

### Security fixes

What the stricter checks change for an app is [on the Upgrade page](https://github.com/qruto/nuxt-backend/blob/v0.7.2/website/content/docs/07.operate/9.releases/3.upgrade.md#safety-checks-refuse-what-they-could-not-finish).

- **Search** (apps that export one): signed-out people are refused, unless you allow them.
- **Moderation** (apps that check images or text): an answer the package can't read now refuses the content, where 0.6 took it as clean. Flagged content is no longer sent to a second service.
- **AI spending** (apps with a daily limit): the limit holds again after someone has switched the AI pause off.
- **Unsubscribe links** (apps that send news or marketing): past the rate limit, the person is told to try again. 0.6 said it had worked.
- **Delivery status of an email**: only the person it was sent to and administrators can read it.
- **Administrator visits**: during a visit to someone's account, an administrator can no longer turn on a share link or cancel a job.
- **Webhooks**: an email webhook is verified before anything in it is read, and the delivery log keeps codes instead of error messages.
- **Your own `invite` email**: names arrive without links.
- **Administrator visits and re-authentication**: the session checks are stricter.
- **Limits per address** (everyone off Vercel): behind a CDN, [name the header it writes](https://nuxt-backend.dev/docs/ship/security/rate-limits#the-visitors-address).
- **Passwords** (apps that turned them on): signing in, signing up and resetting a password have a limit.
- **Recovery codes**: a refused sign-in no longer uses one up. An account that signs in only with passkeys always keeps one.
- **New-device emails** also reach an account that nobody used for a year.
- **Knowledge documents** (apps with AI search): only the person who added a document, or an admin, can replace it.
- **Gifts**: a gift whose refund is still open can't be claimed.
- **Push notifications** go to public addresses only.
- **Topic choices for email** stay with their person when someone else signs up with that person's old address.
- **Referrals**: a mailbox stays referred once, also after the person who referred it deletes their account.
- **Storage choices**: allowing storage counts against the limit on writes.
- **Billing links**: they open over HTTPS only, and the opened page can't reach back into your app.
- **The Convex command line** (everyone who runs `npx convex dev`): `convex` 1.32 to 1.47 has published security advisories that concern your own computer. 0.7 requires 1.49.

### Fixes

- **Pages rendered at build time** start in current Chrome. The security policy of 0.6 could make it refuse your app's own files there, so the page showed but nothing on it worked.
- **Credits held by an AI run that crashed** go back to the balance by themselves. In 0.6 they stayed lost with Stripe, Dodo and Creem, and with Polar until the next sync.
- **Refunds**: an order has one refund on its way at a time, so pressing the button twice can't pay twice. Cancelling a gift asks first, because its purchase is refunded.
- **Part refunds** take back their share of the order's credits, rounded down. With Stripe, Dodo and Creem, 0.6 took none until the whole order was refunded.
- **Trials** are offered only to people who can still have one. The pricing page of 0.6 promised one to everybody on the free plan, and the checkout then asked for the full price. A card declined at the checkout doesn't use the trial up.
- **A payment that fails** on Dodo is named when the person comes back to your app.
- **The portal of a workspace** on Polar opens for its admins too. In 0.6 only the owner could open it.
- **The pricing, gift and referral pages** exist only in an app that sells something. 0.6 served them empty in every app.
- **The free plan has its name** in `useBilling().plan` with every provider. With Stripe, Dodo and Creem it was `null`.
- **AI chat** works once deployed. In 0.6 it failed there.
- **Error reports from your Nuxt server** reach your monitoring service in production. The build dropped the code that sends them.
- **Credits with Stripe, Dodo or Creem** are right after a switch from monthly to yearly, and end with the plan. A credit pack sold through Stripe is granted once, not twice.
- **Deleting a workspace** deletes what the package keeps for it, and its customer at the billing provider. 0.6 left all of it behind. Your own tables have the new `workspace:deleted` hook.
- **Leaving or deleting the workspace you are in** opens another of yours, or a new personal one after your last. 0.6 left you in none until your next sign-in.
- **Someone removed from a workspace** disappears from its presence room `workspace:<id>` at once.
- **What needs a person raises an alert**: a payment that gave nobody anything, and an email, gift or erasure that ran out of tries. 0.6 only wrote it in the log.
- **The admin console** offers to replay a webhook only where the provider can send it again: Polar and Resend. On Stripe, Dodo and Creem, use the provider's dashboard.
- **Events**: your hook for events, now `event:recorded`, hears all of them, those of email, jobs and reports too.
- **Email webhooks** that arrive twice at the same moment run your code once.
- **The data export** has what 0.6 left out, such as trials, invitations, devices and AI jobs. Long lists are no longer cut, and the file says when something didn't fit.
- **The legal pages** state only what the app does. The privacy page now names a legal basis for each purpose, transfers and every right. [Check them](https://nuxt-backend.dev/docs/ship/compliance/privacy#name-your-legal-bases): they are a starting point, not legal advice.
- **The EU withdrawal period** ends when the last day is over everywhere, and never on a weekend. 0.6 closed it exactly 14 days after the purchase. The withdrawal button is now in the packaged settings, and a referral reward waits 19 days at least, where it was 14.
- **Old invitations** are deleted 30 days after they expired, also those people answered.
- **Numbers, dates and prices** read the same on the server and in the browser.
- **The consent prompt** no longer covers the documents it asks about, and has a way to sign out.
- **Keyboard and screen readers**: when an action takes its button away, focus moves to what replaced it. A sign-out is announced.
- **The authenticator app setup** shows a QR code, drawn in the browser.
- **An app without billing** has a `/settings` page that works, without warnings about missing billing functions.
- **An upload whose check failed** goes after a day and gives its space back. In 0.6 it counted against the quota for good.
- **The account data export** works for accounts with large files. Files over 10 MB have their own link.
- **An AI image** is kept when its file takes no provenance mark. In 0.6 the run failed after you paid for it.
- **A waitlist answer** is kept when others type the same address in the meantime.
- **Receiving a gift** offers only the workspaces you own or administer.
- **The activity trail** shows who left a workspace.
- **The `/admin` page** opens for everyone you name in `adminRoles` or `adminUserIds`.
- **On Vercel**, a page starts without waiting for the bot check.
- **`eject page:<name>`** writes the file where Nuxt looks for it, also for a page you moved.
- **`init`** no longer writes `^undefined` as the version of the MCP package.

## v0.6.0

[compare changes](https://github.com/qruto/nuxt-backend/compare/v0.5.1...v0.6.0)

### 🚀 Enhancements

- ⚠️  Test every feature from the examples, and require Nuxt 4.7.0 ([#271](https://github.com/qruto/nuxt-backend/pull/271))

#### Auth

- Authenticator app after a sign-in code, presence, and nuxt-convex-module 0.15.2 ([#265](https://github.com/qruto/nuxt-backend/pull/265))
- An opt-in convex auth mode, sign-in only ([#266](https://github.com/qruto/nuxt-backend/pull/266))

#### Billing

- Sell through Stripe Managed Payments, Dodo Payments and Creem ([#264](https://github.com/qruto/nuxt-backend/pull/264))
- Run setupBilling on Stripe, Dodo and Creem ([#267](https://github.com/qruto/nuxt-backend/pull/267))

#### Waitlist

- A credit per friend, a private rank and planned waves ([#272](https://github.com/qruto/nuxt-backend/pull/272))

### 🩹 Fixes

#### Billing

- Hold a refund that comes before its order, and tie yearly months to their order ([#269](https://github.com/qruto/nuxt-backend/pull/269))

### 📖 Documentation

#### Billing

- Name Stripe, Dodo and Creem where billing still read Polar-only ([#270](https://github.com/qruto/nuxt-backend/pull/270))

### 🤖 CI

#### Deps

- Bump the actions group across 2 directories with 7 updates ([#273](https://github.com/qruto/nuxt-backend/pull/273))

#### ⚠️ Breaking Changes

- ⚠️  Test every feature from the examples, and require Nuxt 4.7.0 ([#271](https://github.com/qruto/nuxt-backend/pull/271))

### ❤️ Contributors

- Slava Razum ([@slavarazum](https://github.com/slavarazum))

## v0.5.1

[compare changes](https://github.com/qruto/nuxt-backend/compare/v0.5.0...v0.5.1)

### 🩹 Fixes

#### CLI

- Give a new app a home page, and deny pnpm's second copy of the skills ([#255](https://github.com/qruto/nuxt-backend/pull/255))

#### Deps

- Take node-forge 1.4.3 under listhen ([#251](https://github.com/qruto/nuxt-backend/pull/251))
- Take hono 4.13.18 and @hono/node-server 2.1.7 ([#253](https://github.com/qruto/nuxt-backend/pull/253))
- Take nuxt-convex-module 0.14.3 ([#256](https://github.com/qruto/nuxt-backend/pull/256))

### ✅ Tests

#### Guidance

- Hold the rename map to its contract in a measured project ([#250](https://github.com/qruto/nuxt-backend/pull/250))

#### Panels

- Pin the spend-limit test to midday before it buys credits ([#254](https://github.com/qruto/nuxt-backend/pull/254))

#### Upgrade

- Upgrade from the starter 0.5.0 shipped ([#249](https://github.com/qruto/nuxt-backend/pull/249))

### ❤️ Contributors

- Slava Razum ([@slavarazum](https://github.com/slavarazum))

## v0.5.0

[compare changes](https://github.com/qruto/nuxt-backend/compare/v0.4.0...v0.5.0)

### 🚀 Enhancements

#### Billing

- Let an app's own pricing and billing pages do what the packaged ones do ([#241](https://github.com/qruto/nuxt-backend/pull/241))

#### Growth

- Let an app's own waitlist, invite and referral pages do what the packaged ones do ([#240](https://github.com/qruto/nuxt-backend/pull/240))

### 🩹 Fixes

#### CLI

- Name the release that removed a variable as a release ([#243](https://github.com/qruto/nuxt-backend/pull/243))
- Name the project's package manager in init's next steps ([#245](https://github.com/qruto/nuxt-backend/pull/245))

#### API

- Provide only the namespaces codegen listed, so the packaged `/waitlist`, `/invite` and `/r/:code` pages no longer call functions of a backend file the app doesn't have, such as `backend/access.ts` ([#247](https://github.com/qruto/nuxt-backend/pull/247))

### 📖 Documentation

- Cover pnpm 12 beside pnpm 11 ([#246](https://github.com/qruto/nuxt-backend/pull/246))

### ✅ Tests

#### Upgrade

- Upgrade from the starter 0.4.0 shipped ([#242](https://github.com/qruto/nuxt-backend/pull/242))

### ❤️ Contributors

- Slava Razum ([@slavarazum](https://github.com/slavarazum))

## v0.4.0

[compare changes](https://github.com/qruto/nuxt-backend/compare/v0.3.0...v0.4.0)

What moving comics.my to 0.3 turned up. A job charged by what it made keeps its result when billing refuses the charge, and settles it later. Gifts sell from a form, and plan changes say what they do first. Photos are made ready in the browser, and a checked upload is accepted in one call. Member tickets credit their member as a referral. An install prompt and new UI tokens arrive. Fixes land in the CLI's `upgrade`, `doctor` and `deploy`, and in how an app page replaces a packaged one.

### Upgrading from 0.3

Each change, with the edit to make, is on the [Upgrade page](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md). In short:

- **`doctor --fix` asks before it syncs email.** At a terminal it asks; in CI it syncs only with `--yes`.
- **A deploy runs the package's migrations.** `npx nuxt-backend deploy` and `deploy --build` run the data migrations and the workpool's backfill after a production push. A migration that fails fails the deploy.
- **Dev modules come from `/_dev/`** on `nuxt dev`, unless the app sets `app.buildAssetsDir`. Match `/_dev/` in a dev proxy rule or test matcher that matched `/_nuxt/`.
- **A replaced page follows its shape.** A page of the packaged page's shape replaces it, `app/pages/r/[code].vue` included, where 0.3 registered both. A catch-all or optional one still doesn't, and the packaged page stays beside it.
- **Prices keep their currency's own digits.** JPY, KRW and the other zero-decimal currencies are whole units, where 0.3 divided them by 100. A whole USD price reads $99 in the renewal email. Without @nuxtjs/i18n, money and dates render in English for every visitor, where 0.3 used the visitor's own locale.
- **Plan switches ask first**, and bill the difference at once (`proration: 'invoice'`).
- **A job waits for billing to catch up.** A job whose first step finds billing not synced yet waits about five minutes and runs once billing syncs; only if it never does does it fail `not_ready`, where 0.3 failed `insufficient_credits` at once. A charge by output the provider refuses leaves the job `done`, retried in the background when the refusal may pass, given up at once when it won't.
- **Member tickets and referrals.** Pass `access.memberTickets({ referrals })` for each friend a ticket admits to count as its member's referral.

### New

- **AI jobs.**
  - A charge by output the provider refuses no longer fails the job, which ends `done`: a refusal that may pass leaves it owed and retried in the background under the hold's id, one that won't gives it up at once. `defineJobQueue({ onOwedCharge })` hears how it ends; the admin Queue tab offers "Retry the charge".
  - `job.charge(n, { metadata })` is checked against the provider's limits up front.
  - A step knows its job's owner (`ctx.job.owner`, `ctx.job.userId`).
  - Image refusals read as blocked, and an image call that drew nothing is tried once more.
  - The test kit adds `stubBillingProvider()`, `TEST_UNSAFE_CODE(codes)` and `fileExists`, and `drain` takes `{ until }`.
- **Billing.**
  - `useGiftForm()` and `<GiftForm>` sell gifts from the packaged `/gifts` page. They are experimental, like the gift lengths they sell. `useGiftList()` and `<GiftList>` are public.
  - `useBilling().changeOf(productId)` previews a plan change, trials included. The settings' plan section can change or pause a plan for 1 to 3 months.
  - `useWithdrawal()` reads the withdrawal window.
  - Pricing reads `?plan=` and `?interval=` from the address, takes a return URL per action (`successUrl`), and keeps the offer window on the page's clock.
- **Uploads.**
  - `storage.acceptUpload(ctx, storageId, { check, safety, about, keep })` runs the check, the content check and the keep in one call.
  - `preparePhoto(file, options)`, with `isPhotoFile` and `PhotoPrepError`, makes a photo ready in the browser: HEIC decoded (`heic-to`, an optional peer), turned upright, scaled, re-encoded, its metadata dropped.
- **Growth.**
  - Member tickets credit their member as a referral (`access.memberTickets({ referrals })`, `referrals.claimFor`).
  - `/invite` takes a typed code. `/waitlist` joins without a token and follows the launch phase.
  - `useReferralInvite().closed` and `useWaitlist().shareLink`.
- **UI.**
  - Tokens for tracking (`--bk-tracking-heading`, `--bk-tracking-control`, `--bk-tracking-label`), for outline widths (`--bk-border-width-surface`, `--bk-border-width-control`) and for a press (`--bk-shadow-control-hover`, `--bk-shadow-control-active`, `--bk-offset-control-hover`, `--bk-offset-control-active`, `--bk-transition-control`). Left unset, nothing looks different.
  - `useInstallPrompt()` for an app's own install button, and `backend.installable` takes `id`, `lang`, `orientation` and `browserBanner`.
  - `useReportAppeal()` is public, for an app's own report page.
  - A refusal from a service that is down reads its service's sentence (`errors.unavailable_<service>`).
- **CLI.**
  - `doctor` reports `.env.example` drift (`env-example`) for the capabilities the app uses, and warns when it cannot read the file.
  - On Vercel, an app with nuxt-site-config gets a preview's branch URL as its site and `indexable: false`, below its own `site` options.
- **Nuxt module.** A production build reloads a page once when its code fails to load before the app has started (`chunkRecovery`). `useLoginFlow()` adds `webAuthnSupported`.

### Fixed

- **CLI.**
  - `upgrade --dry-run` reads the app's own `nuxt.config` and `app.config`, where it showed `brand.generated.ts`, `labels.generated.ts` and moved page paths being emptied.
  - `backendEslint()` ignores the module's `*.generated.ts`.
- **Pages.**
  - The packaged sign-in replaces its history entry and never returns to `/login`.
  - With `pages.login: false`, the page guard and the session-ended watch send a visitor to `/login`.
  - The development defaults (no rate limiter, HSTS or `upgrade-insecure-requests`) survive the app's own `security` options.
- **Email.** On a `development` deployment, the contact form's copy for the team goes to the sandbox inbox. Elsewhere outside production, test mode holds it back, and the message waits in the admin console.
- **Billing.** Money is formatted by the currency's smallest unit, and money and dates in the app's locale, so a server render and its hydration agree.
- **Access.** The links the pages and composables build (share, ticket, referral, access, checkout) read the request's own `Host` on the server, never `X-Forwarded-Host`.

### 🚀 Enhancements

#### AI

- Jobs that bill like a print shop ([#234](https://github.com/qruto/nuxt-backend/pull/234))

#### Billing

- Buy gifts from a form, confirm plan changes, and read pricing from the address ([#236](https://github.com/qruto/nuxt-backend/pull/236))

#### UI

- Tracking, press and border tokens, an install prompt, and refusals worded by service ([#237](https://github.com/qruto/nuxt-backend/pull/237))

#### Uploads

- Accept a checked upload in one call, and prepare photos in the browser ([#235](https://github.com/qruto/nuxt-backend/pull/235))

#### Access

- Tickets carry the referral, and the growth pages follow the launch phase ([#238](https://github.com/qruto/nuxt-backend/pull/238))

### 🩹 Fixes

#### CLI

- Read the real config in upgrade --dry-run, confirm email sync, migrate on deploy ([#232](https://github.com/qruto/nuxt-backend/pull/232))

#### Nuxt module

- App pages decide what a replaced page keeps, and safe defaults for dev and a failed chunk ([#233](https://github.com/qruto/nuxt-backend/pull/233))

### 🏡 Chore

- Take nuxt-convex-module 0.14.1 and explain the glob alert after 0.3.0 ([#229](https://github.com/qruto/nuxt-backend/pull/229))

### ✅ Tests

#### Upgrade

- Upgrade from the 0.3.0 starter, and drift the repair tests' own copy ([#231](https://github.com/qruto/nuxt-backend/pull/231))

### 🤖 CI

- Run e2e in its own job, retry registry lag, give lychee more time ([#230](https://github.com/qruto/nuxt-backend/pull/230))

### ❤️ Contributors

- Slava Razum ([@slavarazum](https://github.com/slavarazum))

## v0.3.0

[compare changes](https://github.com/qruto/nuxt-backend/compare/v0.2.1...v0.3.0)

The work comics.my, the first app built on 0.2, had to do itself moves into the package: hearing when a job ends and charging for what it made, image models and pluggable moderation, welcome credits and a billing that waits to launch, member tickets, labels in emails, the report form and the legal pages, and test helpers. Under it: Better Auth 1.7 on nuxt-convex-module 0.14, which closes the Better Auth security advisories.

### Upgrading from 0.2

Each change, with the edit to make, is on the [Upgrade page](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md). In short:

- **Better Auth 1.7.** The package runs `better-auth` 1.7 (`>=1.7.16`), `@convex-dev/better-auth` 0.13 and `nuxt-convex-module` 0.14. A Better Auth plugin you add through `authOptions` must support 1.7, and `getIp` from `better-auth/api` is now `getIP`.
- **Deploy the backend, then upgrade.** The `backend` component gains tables and fields. Start `npx nuxt-backend dev` once, then run `npx nuxt-backend upgrade`; in production, run `npx nuxt-backend upgrade --prod --yes` after the deploy. It also runs the workpool's backfill in every pool.
- **Passkeys check the person.** Every passkey ceremony requires a fingerprint, face or PIN, so a passkey a security key with no PIN saved under 0.2 is refused. `resolveSignInMethod` is deprecated.
- **Labels reach the backend.** `upgrade` writes `backend/labels.generated.ts`. Pass its `labels` to `setupEmail` and drop the copy your `messages` repeated from app config.
- **Billing waits to launch.** A production deployment with no billing token or no production catalog reads "Plans open soon" and refuses a sale as `unavailable` (reason `not_launched`). Drop a sales switch of your own for `usePricing().launched`. `billing sync` wants a price in the organization's default currency.
- **Moderation verdicts** name shared categories. The classifier's own codes move to `codes`.
- **A job step** stops its model calls at its `timeout`, 3 minutes by default.
- **`@sentry/nuxt` `^11.10.0`**, for the browser's reports through the tunnel on the app's own origin.
- **`@polar-sh/checkout` 0.6** comes with the package. Pin it yourself only if you import it too, and then at `^0.6.0`.
- **`nuxt dev`** turns off `nuxt-security`'s rate limiter, `upgrade-insecure-requests` and HSTS. A `$development.security` block that did the same can go.

### New

- **AI jobs.**
  - `onJobEnd` runs once for every job that ends, however it ends, and app code can read and cancel jobs with `jobs.get` and `jobs.cancel`.
  - `job.charge(n)` bills what a job made, capped at the hold taken at enqueue, and refunds the rest. A job can run free.
  - `ctx.image()` draws with image models inside a step.
  - `setupAi({ gateway })` chooses the AI gateway, and `setupAi({ routes })` gives some models a gateway order of their own.
  - `retryable()` marks a failure worth another try.
- **Moderation.**
  - `setupAi({ moderation })` sets a policy: `block`, `escalate`, and how long flags are kept. The admin console lists the flags.
  - Providers plug in over the default classifier, Llama Guard 4 (text and images): Azure Content Safety, OpenAI moderation, and Arachnid Shield for known abuse imagery. Each decision is recorded as the statement of reasons.
- **Billing.** Welcome credits on the free plan (`credits: { meter, units, once: true }`). `usePricing().launched`. `PricedPlan.gift` lists a plan's gift lengths at live prices. `npx nuxt-backend billing resync` refreshes every entity's entitlements, paced under the provider's rate limit.
- **Growth.** `access.memberTickets` with `useMemberTicket()`, so members bring friends. The waitlist records the campaign source. `npx nuxt-backend access admit <email>`.
- **Email.** A `notification` template that an app can switch by kind.
- **UI.**
  - Font, border and shadow tokens, and one `[data-backend]` root attribute.
  - `useReportForm`, which sends a DSA notice, and `useSignInAlerts`.
  - `LegalProcessors`, `LegalStorage` and the other legal components, for Content pages.
  - PWA manifest colours and icons.
  - `useReferralInvite` and `useEmailLink` are auto-imported.
- **Data and tests.**
  - `nuxt-backend/test` adds `upload`, `seedCredits`, `seedBilling`, `drain` and `stubStorageFetch`.
  - `storage.expire`, `shareable({ onEnable })`, and `defineRetention({ schedule })`.
- **CLI.**
  - `doctor --prod` reads billing's launch state, checks for a `spendLimit`, and says where to set up an uptime monitor and each AI gateway's own cap.
  - `deploy --build` uses the project's package manager.
  - `upgrade` runs the workpool backfill.
- **Security.**
  - Other sites can load the og images and the logo.
  - `@nuxt/content`'s WASM is allowed.
  - Browser error reports go through Sentry's managed tunnel.

### From nuxt-convex-module 0.13 and 0.14

- The Better Auth client loads on first use: a page a signed-out visitor only reads downloads none of it, which makes the starter's entry about 11 kB (gzip) smaller.
- A failed server `fetchQuery`, `fetchMutation` or `fetchAction` names its function.
- The upload field runs on `useUploadQueue`. It tells a refusal from a failure, retries a failure from where it stopped, and takes a `prepare` step.
- A live connection stays signed in across auth changes, and a failed token refresh keeps the session's token.
- `useAsyncQuery` stops reporting a failed server read once the live query has a value.

### 🚀 Enhancements

#### AI

- Choose the AI gateway with setupAi({ gateway }) ([#193](https://github.com/qruto/nuxt-backend/pull/193))
- Hear of every job's end with onJobEnd, and read and cancel jobs from app code ([#206](https://github.com/qruto/nuxt-backend/pull/206))
- Charge a queued job for what it made, run one free, and read a cold balance at start ([#209](https://github.com/qruto/nuxt-backend/pull/209))
- Draw with image models in job steps, route some models per gateway, and bound each step ([#210](https://github.com/qruto/nuxt-backend/pull/210))
- Set a moderation policy, keep its flags, and list them in the admin console ([#211](https://github.com/qruto/nuxt-backend/pull/211))
- Moderate with pluggable providers over shared categories, and record each decision ([#218](https://github.com/qruto/nuxt-backend/pull/218))

#### Billing

- Welcome credits, a not-launched state for production, and gift lengths on plans ([#203](https://github.com/qruto/nuxt-backend/pull/203))

#### CLI

- Billing resync, access admit, deploy --build package manager, upgrade workpool backfill ([#202](https://github.com/qruto/nuxt-backend/pull/202))
- Doctor --prod reads billing's launch state, an uptime monitor and the AI gateway budget ([#214](https://github.com/qruto/nuxt-backend/pull/214))

#### Email

- Render notification emails through a notification template an app can switch by kind ([#215](https://github.com/qruto/nuxt-backend/pull/215))

#### UI

- Font, border and shadow tokens and one [data-backend] root ([#201](https://github.com/qruto/nuxt-backend/pull/201))
- UseReportForm, useSignInAlerts, legal and DSA components, PWA manifest options ([#205](https://github.com/qruto/nuxt-backend/pull/205))

#### Access

- Member tickets, and the waitlist records the campaign source ([#207](https://github.com/qruto/nuxt-backend/pull/207))

#### Base

- Adopt nuxt-convex-module 0.14, load the auth client on first use, retry a failed upload ([#217](https://github.com/qruto/nuxt-backend/pull/217))

#### Composables

- Register useReferralInvite and useEmailLink, and read the invite on the server ([#182](https://github.com/qruto/nuxt-backend/pull/182))

#### Data

- Test kit helpers, file expiry, share-link hooks and scheduled retention ([#197](https://github.com/qruto/nuxt-backend/pull/197))

#### Labels

- Carry app config labels to emails and notifications as labels.generated.ts ([#221](https://github.com/qruto/nuxt-backend/pull/221))

### 🩹 Fixes

- Address the CodeRabbit findings left on the 0.3.0 pull requests ([#216](https://github.com/qruto/nuxt-backend/pull/216))

#### AI

- Give a budget back what a run did not spend ([#184](https://github.com/qruto/nuxt-backend/pull/184))

#### Auth

- Take @convex-dev/better-auth 0.12.7 ([#185](https://github.com/qruto/nuxt-backend/pull/185))
- ⚠️  Move to Better Auth 1.7 and nuxt-convex-module 0.13 ([#188](https://github.com/qruto/nuxt-backend/pull/188))
- ⚠️  Require passkey user verification and name a ban's end ([#198](https://github.com/qruto/nuxt-backend/pull/198))

#### Billing

- Pace billing resync under the provider's rate limit, say what doctor skipped ([#222](https://github.com/qruto/nuxt-backend/pull/222))
- Attach missing plan benefits, require the org's currency, settle gifts on return ([#223](https://github.com/qruto/nuxt-backend/pull/223))

#### Playground

- Name the site's email languages, and document app config versus messages ([#224](https://github.com/qruto/nuxt-backend/pull/224))

#### Security

- Keep the limiter, the upgrade and HSTS off nuxt dev ([#180](https://github.com/qruto/nuxt-backend/pull/180))
- Let other sites load og images and the logo, allow Content's WASM ([#199](https://github.com/qruto/nuxt-backend/pull/199))

#### Labels

- Warn in development when titleYours shadows an override ([#183](https://github.com/qruto/nuxt-backend/pull/183))

#### Monitoring

- Let the browser's error reports through connect-src ([#181](https://github.com/qruto/nuxt-backend/pull/181))
- ⚠️  Send browser reports through Sentry's managed tunnel ([#200](https://github.com/qruto/nuxt-backend/pull/200))

#### Scripts

- Drop the reset steps that call functions 0.2.0 removed ([#220](https://github.com/qruto/nuxt-backend/pull/220))

### 📖 Documentation

- Describe built features as they are, drop the 0.2 preview upgrade notes ([#204](https://github.com/qruto/nuxt-backend/pull/204))

#### Docs

- Describe the code as it is, without 0.2.0 transition markers ([#192](https://github.com/qruto/nuxt-backend/pull/192))

#### Upgrade

- Add the passkey, ban and Better Auth 1.7 sections for 0.3 ([#226](https://github.com/qruto/nuxt-backend/pull/226))

### 🏡 Chore

#### Budgets

- Re-measure the tarball after the 0.3.0 lanes merged so far ([#212](https://github.com/qruto/nuxt-backend/pull/212))

#### Lint

- Run local lint on one worker with a cache, keep CI uncached ([#208](https://github.com/qruto/nuxt-backend/pull/208))

### 🤖 CI

- Cache the Convex local backend, fetched through the GitHub API ([#194](https://github.com/qruto/nuxt-backend/pull/194))
- Fall back to the CLI's download when the Convex backend archive is bad ([#196](https://github.com/qruto/nuxt-backend/pull/196))

#### Website

- Cut the Vercel build's billed minutes ([#219](https://github.com/qruto/nuxt-backend/pull/219))

#### Deps

- Bump the actions group across 1 directory with 2 updates ([#186](https://github.com/qruto/nuxt-backend/pull/186))
- Bump step-security/harden-runner from 2.22.3 to 2.22.4 ([#195](https://github.com/qruto/nuxt-backend/pull/195))

#### ⚠️ Breaking Changes

- **Auth:** ⚠️  Move to Better Auth 1.7 and nuxt-convex-module 0.13 ([#188](https://github.com/qruto/nuxt-backend/pull/188))
- **Auth:** ⚠️  Require passkey user verification and name a ban's end ([#198](https://github.com/qruto/nuxt-backend/pull/198))
- **monitoring:** ⚠️  Send browser reports through Sentry's managed tunnel ([#200](https://github.com/qruto/nuxt-backend/pull/200))

### ❤️ Contributors

- Slava Razum ([@slavarazum](https://github.com/slavarazum))

## v0.2.1

[compare changes](https://github.com/qruto/nuxt-backend/compare/v0.2.0...v0.2.1)

Fixes from the first apps built on 0.2.0, and the per-visitor sign-in limits behind an app's server.

### Upgrading from 0.2.0

- **Export `getCancelFlow` from `backend/billing.ts`** next to `cancelSubscription`. `<CancelFlow>`
  reads it to know ahead whether a save offer can stand; where none can, its button reads "Cancel my
  plan" and asks to confirm. Without the export the flow keeps "Continue" as before, and
  `nuxt-backend doctor` names it missing.
- **Set `PROTECTION_PROOF_SECRET` on both sides** (the app's server and the deployment, the same
  value) to limit sign-in by each visitor's address. Without it, every visitor behind the app's
  server shares one bucket, as before. Set it on the app first and deploy it, then on the
  deployment: a deployment that holds it refuses sign-in codes the app has not signed.
- **Overrides of the credit labels** (`credits`, `usage`, `settings`, `pricing`) now take `{unit}`
  in place of the word "credits". Old overrides still render; development warns that `{unit}` is
  missing.
- **Overrides of a notification's `title` or `body`, with `billTo: 'user'`.** A kind about the
  reader's own plan, credits or gift now reads `titleYours` and `bodyYours` first. Where the package
  words one, an override of the plain `title` or `body` stops showing, in the inbox and the email,
  and the packaged words read instead. Override `titleYours` or `bodyYours` as well. The release
  after 0.2.1 warns about it in development, when the inbox reads such a notification.

### New

- `meters: { <name>: { unit: { one, other } } }` in the billing catalog names what a meter counts,
  and the packaged labels say it ("50 pages left").
- `setupNotifications({ kinds })` lists only the notification kinds an app sends. Without it, the
  kinds of gifts, passes, reverse trials and referrals stay off the list until the deployment has
  used the feature.
- Notifications about the reader's own plan, credits or gift say "your" in apps that bill the
  person (`billTo: 'user'`), in all five languages.
- `useAuth().isReady`, and `nuxt-backend billing reset` for billing data of another provider
  organization.

### 🚀 Enhancements

#### Billing

- Detect billing data of another organization, reset it with billing reset ([#176](https://github.com/qruto/nuxt-backend/pull/176))

### 🔥 Performance

#### Auth

- Keep the admin and organization error tables out of every page ([#164](https://github.com/qruto/nuxt-backend/pull/164))

### 🩹 Fixes

#### AI

- Check images alone on the convex gateway, time the check out, refuse with a code ([#166](https://github.com/qruto/nuxt-backend/pull/166))

#### Auth

- Limit by each visitor's address behind the app's auth proxy ([#162](https://github.com/qruto/nuxt-backend/pull/162))
- Expose useAuth().isReady for signed-in reads ([#168](https://github.com/qruto/nuxt-backend/pull/168))

#### Billing

- Take the provider's customer session token off the checkout return ([#167](https://github.com/qruto/nuxt-backend/pull/167))
- Refuse a customer mapping of another provider organization with its own code ([#169](https://github.com/qruto/nuxt-backend/pull/169))
- Confirm a cancel no offer can follow, and name a meter's unit in the labels ([#178](https://github.com/qruto/nuxt-backend/pull/178))

#### Email

- Pace email sync to the provider's rate limit and retry a 429 ([#170](https://github.com/qruto/nuxt-backend/pull/170))

#### Notifications

- Send transactional kinds past the weekly cap and quiet hours ([#165](https://github.com/qruto/nuxt-backend/pull/165))
- Word a person's own plan as theirs, list only the kinds an app sends ([#177](https://github.com/qruto/nuxt-backend/pull/177))

#### UI

- Keep the token defaults in a layer below every other ([#174](https://github.com/qruto/nuxt-backend/pull/174))

#### Website

- Serve Markdown twins as Markdown without a trailing slash ([#175](https://github.com/qruto/nuxt-backend/pull/175))

### ❤️ Contributors

- Slava Razum ([@slavarazum](https://github.com/slavarazum))

## v0.2.0

[compare changes](https://github.com/qruto/nuxt-backend/compare/v0.1.0...v0.2.0)

The first real release. `0.1.0` was a throwaway test publish and is deprecated on npm.

One Nuxt module gives a client app its complete backend on Convex: sign-in, workspaces, plans and
credits, email, notifications, metered AI and the pages that use them. Development runs on the
providers' own test modes (Polar's sandbox, Resend's test addresses, sign-in codes in your
terminal), and nothing is simulated.

**Start:** `npm create nuxt@latest my-app -- -t gh:qruto/nuxt-backend/templates/starter`, or
`npx nuxt module add nuxt-backend` in an app you have. The
[Quickstart](https://nuxt-backend.dev/docs/start/quickstart) takes it from there, and the
[tutorial](https://nuxt-backend.dev/docs/start/tutorial) builds Panels, the comic-strip maker the
[public demo](https://nuxt-backend.dev/playground) runs.

### Highlights

- **Sign-in without passwords:** email codes bound to the browser that asked, passkeys, passkey-only
  accounts, a recent sign-in for sensitive actions, launch phases with invite codes and a waitlist.
- **Billing as code:** a catalog in `backend/billing.catalog.ts`, synced to Polar; monthly and yearly
  plans, a real free plan, prices in several currencies, server-rendered pricing, server-enforced
  feature gates and quotas, prepaid credits spent with reserve, run and settle; gifts, plan passes,
  referrals, promotions, a cancel flow with save offers, and the EU withdrawal button.
- **Email that respects people:** one template registry, themed, in each recipient's language, with
  delivery tracking, suppressions, preferences, one-click unsubscribe, lifecycle flows and inbound mail.
- **AI, metered:** model calls and generation jobs through the Convex AI Gateway that hold credits
  until they run, a daily spend limit that pauses AI, moderation, and AI-generated labels.
- **A UI you can own:** packaged pages and components with tokens in `@layer nuxt-backend`, labels in
  five languages, slots, part swapping, headless composables, `css: false` and `nuxt-backend eject`.
- **Operations:** an admin console (users, workspaces, billing, revenue, email suppressions, webhooks
  with replay, flags, reports, waitlist, queues), Sentry, rate limits, bot checks, `doctor --prod`
  and one-command deploys to Vercel.
- **For coding agents:** version-locked skills, a developer MCP server and a docs MCP.

### Coming from a preview of `main`

`npx nuxt-backend upgrade` repairs the scaffold and migrates data; it rewrites none of your code.
The [Upgrade page](https://github.com/qruto/nuxt-backend/blob/v0.8.0/website/content/docs/07.operate/9.releases/3.upgrade.md) lists every rename between
the previews with the edit to make. Its preview sections leave the page with the next release.

### Behaviour changes in testing

- Over `createBackendMock()`, a one-shot query nothing has answered yet now stays loading, as it
  does against a real backend. It used to read as an `unavailable` error, so a page test that
  asserted that error for a missing answer now sees `isLoading` instead: give the query its
  answer in `state.queries` (or with `stub`) when the test needs data.

### Requirements

Nuxt ≥ 4.6.2 (not yet Nuxt 5), Node ≥ 24.11, Convex ≥ 1.46.

The full pre-release history, every pull request since the `0.1.0` test publish, is in the compare view above.

### ❤️ Contributors

- Slava Razum ([@slavarazum](https://github.com/slavarazum))

## v0.1.0

A throwaway test publish (2026-06-15). The first real release is `v0.2.0`; once it is live, `0.1.0` is deprecated on npm, so installing it warns to upgrade.
