---
name: nuxt-backend-billing
description: Billing in a Nuxt app on nuxt-backend. The catalog as code (meters, plans, packs, features and promotions in backend/billing.catalog.ts, then billing sync), the billing providers (Polar, Stripe, Dodo, Creem), pricing with PricingTable, checkout and the customer portal, plan changes, feature gates and plan quotas, prepaid credits and top-ups, features and lifetime access sold for one payment, orders and usage history, and who may manage billing in a workspace. Use when adding or changing plans, prices, a one-time purchase, a paywall, feature gate or plan quota, a checkout or portal button, credit spending or balances, or billing permissions. Read the nuxt-backend core skill first.
---

# nuxt-backend: billing

Each workspace, or each person with `billTo: 'user'`, has a plan, a credit balance and invoices of its
own. The server decides what is sold; the client reads state and starts sessions. The `nuxt-backend` core skill
holds the rules every change follows. Gifts, promotions, plan passes and the cancel flow are in
`nuxt-backend-growth`, and metered AI calls in `nuxt-backend-ai`.

## Turn it on

- Billing is one key in `backend/backend.ts`: `defineBackend({ ...config, billing: { catalog, products } })`, with
  `catalog` from `./billing.catalog` and `products` from `./billing.generated`. The packaged functions are
  `api.backend.*`. An app has no `backend/billing.ts`.
- Functions of yours use `backend.billing.*` from `./backend`.
- Local work: a test token in `.env.local`, then `npx nuxt-backend env push` and `npx nuxt-backend billing sync`.
  Pay with the test card. Without a token, billing reads as `missing` and nothing is sold.
- `BILLING_PROVIDER` is `polar` (the default), `stripe`, `dodo` or `creem`. The same code runs on each. What one
  can't do is refused as `unavailable`, reason `provider_unsupported`; in a page, ask `useBilling().capabilities`.
- `npx nuxt-backend add billing --catalog <name>` writes that key and a first catalog. The name is what the app sells:
  `subscription` (projects per plan, a trial), `ai-credits` (free credits, a plan with more, a pack), `lifetime` (Pro by
  the month, by the year or once for good), `team` (one price per workspace, members free) or `api` (packs of credits for
  calls with an API key, no subscription). Its names, prices and limits are examples: change them before the first
  `billing sync`. `init` takes the same flag. An app that has a catalog keeps it.

## The catalog

- Plans, packs, meters and features live in `backend/billing.catalog.ts`. Push a change with
  `npx nuxt-backend billing sync`, commit `billing.generated.ts`, and deploy. Never edit the generated file.
- Prices are in cents, `prices: { month, year }`. In several currencies (Polar only):
  `prices: { usd: { month: 2900 }, eur: { month: 2700 } }`. Never convert with a rate in code.
- `{ month: 0 }` is the free plan, at most one. It is the app's own and never a subscription at the provider:
  read it with `useBilling().isFree`, not from a missing subscription.
- A trial runs once per owner. A pricing page of your own shows a plan's trial only while `useBilling().canTrial` is `true`.
- Stop selling a plan with `retired: true`. Never delete it: people may still be on it.
- A pack sells credits, or what its buyer owns for good: `features: ['export_4k']` or `plan: 'pro'` (lifetime access). Don't build a
  one-time purchase of your own beside it. Retire such a pack, never delete it: its owners would lose what they bought.
- A plan's features and limits are read from the deployed catalog: a change, a lower limit too, counts for every subscriber
  from the next deploy. A changed credit amount starts with the next period.
- A changed price differs by provider. Polar: `billing sync` reports the drift and says what to do. Stripe: a new price id, and
  people who pay already keep the old one. Dodo and Creem: the sync updates the product itself, so check their dashboard first.
- Never a quota on members, seats, users, teammates, collaborators, guests or people. The sync refuses it.
- To replace the provider's account, run `npx nuxt-backend billing reset` on a dev deployment. Never clear tables by hand.

## Pricing, checkout and the portal

- `/pricing` and `<PricingTable>` read live prices. Never hard-code a price or a number of credits: read `usePricing()`.
  A card also lists the plan's `description`, limits and features from the catalog: don't repeat them in app config.
- A table of your own is `usePricingTable()` from `#backend/headless`, which checks out by the same rules.
- Buy by catalog key: `checkout({ plan: 'studio', interval: 'year' })`, `checkout({ pack: 'credits500' })`,
  `topUp('credits500')`. Links that do it: `<BillingCheckoutLink plan="studio">` and `<BillingPortalLink>`.
- Someone who already pays changes plan, and doesn't check out again (`forbidden`, reason `already_subscribed`).
- What is owned for good isn't sold again (`forbidden`, reason `already_owned`). Ask `useBilling().owns({ pack: 'export4k' })`
  before you offer it.
- A browser can't choose a trial, a product id, or a discount without a public code. Do that in a server function with
  `backend.billing.checkout(ctx, …)`.
- A checkout returns only to `SITE_URL` or one of `billing: { trustedOrigins }`.

## Plans and subscriptions

- `<WorkspaceSettings>` on `/settings` covers every state of a subscription. For your own page use
  `useWorkspaceBilling()` from `#backend/headless`: `state`, `actions`, `change`, `pause`. Don't work them out again from `useBilling()`.
- Say what a change costs before it happens: `change` carries `when` and the amount. Never charge at once behind
  words that don't say so.
- Cancelling is one step. Never add a question or an offer to it, except with the cancel flow.
- A switch to a cheaper price, or from a yearly one to a monthly one, waits for the end of the paid period, on every provider. Creem keeps no change itself, so
  the backend keeps it there (`capabilities.scheduledChanges` is `false`): never hide a switch for it.

## Gates and quotas

- Check a feature in the function: `feature: 'hd_export'` on a `user` or `member` function, or
  `await backend.billing.requireFeature(ctx, 'hd_export')`. Hiding it in the page is not enough. With `billTo: 'user'`,
  check in the handler.
- In the page: `<Gate feature="hd_export">` with `<UpgradePrompt feature="hd_export" />` as its fallback. After a
  refusal, `feature_required` and `quota_exceeded` carry the `plans` that help, and `feature_required` the `packs` that sell it.
- A quota counts what a workspace holds at once (experimental). Call `backend.billing.requireQuota(ctx, 'projects')` in the
  mutation that inserts, before the insert, and `releaseQuota` where it is removed. Never in an action or a query.

## Credits

- Spend on the server, after the caller is checked: `backend.billing.spendCredits(ctx, { meter: 'credits', value: 1 })`.
- For work that can fail: `reserveCredits`, then `settleSpend`, or `releaseSpend` when it failed. For an AI call use
  `ai.meteredAction`, which does it.
- `refundCredits` needs an `externalId`, so that a retry gives nothing twice.
- Never pass a `userId` that came from the browser.
- Out of credits is `insufficient_credits` with `need` and `balance`. `usePricing().packFor(need - balance, 'credits')` is
  the pack to offer.
- A meter that counts something else names it: `meters: { pages: { unit: { one: 'page', other: 'pages' } } }`. Don't
  change the labels one by one.

## Who may buy

- Only people whose role holds `billing:manage` (the owner, admins, a role the workspace made for it)
  check out, open the portal, change the plan and read invoices. Any member reads the plan and spends credits. An
  administrator visiting an account can't spend or buy.
- In a page, `useBilling().canManage`. In a function,
  `backend.billing.requireEntity(ctx, { access: 'manage', impersonation: 'refused' })`.
- Decide `billTo` before launch: a later change leaves every plan and balance behind.

## Events

- Run code after a payment with `hooks: { 'billing:event': async (ctx, event) => … }` in `defineBackend`. It may run
  twice for one change, so key what it starts on `event.id`.
- Don't send receipts, renewal notices or failed-payment emails: the provider does.
- `http.ts` already serves the webhook at `/billing/events`. Don't write another.

## Tasks

<!-- generated:tasks -->
- [Set up billing](https://nuxt-backend.dev/docs/build/billing/setup): Turn billing on with one key in defineBackend, decide who pays and who may buy, bill each person instead of each workspace, and go live. Reach for `nuxt-backend/billing`.
- [Define and sync your catalog](https://nuxt-backend.dev/docs/build/billing/catalog): Write your plans, packs, features and limits in billing.catalog.ts, and push them to your payment provider with one command. Change them later, or retire a plan without taking it from the people who have it. Reach for `nuxt-backend/billing`.
- [Customize the pricing page](https://nuxt-backend.dev/docs/build/billing/pricing-page): Your app has a pricing page at /pricing as soon as the catalog is synced. Change its words, its currencies and its order, or build a page of your own on the same data. Reach for `usePricing()`.
- [Open checkout and the portal](https://nuxt-backend.dev/docs/build/billing/subscriptions/checkout): Send someone to the provider's payment page for a plan or a pack, bring them back, and open the customer portal. The server decides what may be sold, so a changed request can't buy something else. Reach for `useBilling()`.
- [Gate features and limits by plan](https://nuxt-backend.dev/docs/build/billing/subscriptions/feature-gating): Keep a feature for the people who pay for it: check it in the function that does the work, hide it in the page, and show which plan has it. Limit how many projects or stories each plan allows. Reach for `useFeatures()`.
- [Sell a feature or lifetime access](https://nuxt-backend.dev/docs/build/billing/subscriptions/one-time): Let people pay once and keep it: a single feature, or a whole plan for life. See what happens to a subscription they have, what a refund takes back, and how to stop selling it. Reach for `nuxt-backend/billing`.
- [Show orders, invoices and usage](https://nuxt-backend.dev/docs/build/billing/subscriptions/orders): List what a workspace paid, open an invoice, show where its credits went, and refund an order. Reach for `useOrders()`.
- [Manage subscriptions](https://nuxt-backend.dev/docs/build/billing/subscriptions): People see and change their plan on /settings: upgrade, switch to yearly, cancel, pause. Use the ready-made section, or build your own page with useBilling. Reach for `useBilling()`.
- [Sell and spend credits](https://nuxt-backend.dev/docs/build/billing/credits): Charge for what people use: give credits with a plan, sell more in packs and show the balance. Spend them in your functions only when the work succeeds, and offer the right pack when someone runs out. Reach for `useCredits()`.
- [React to billing events](https://nuxt-backend.dev/docs/build/billing/events): Run your own code when someone pays, changes their plan or gets a refund, and see who emails your customers about it. Reach for `nuxt-backend/billing`.
- [Polar](https://nuxt-backend.dev/docs/build/billing/providers/polar): Set up Polar, the default billing provider: the free sandbox, the access token, the webhook, the settings to check, and the move to production.
- [Stripe](https://nuxt-backend.dev/docs/build/billing/providers/stripe): Sell through Stripe Managed Payments, where Stripe handles the sales tax: the account, the keys, the webhook, and what works differently.
- [Dodo](https://nuxt-backend.dev/docs/build/billing/providers/dodo): Sell through Dodo Payments: the account, the keys for test and live, the webhook, and what works differently.
- [Creem](https://nuxt-backend.dev/docs/build/billing/providers/creem): Sell through Creem: the account, the keys, the webhook you add by hand, and what works differently.
- [Choose a provider](https://nuxt-backend.dev/docs/build/billing/providers): Polar, Stripe, Dodo or Creem take the money for you and handle the sales tax. Your code is the same on each. Compare what they can do, and pick one.
<!-- /generated:tasks -->

## The API

[references/api.md](references/api.md) lists the composables, components, import path, the
`billing sync` flags, doctor findings and env of this area, each with its doc comment's first
sentence.
