---
title: Choose a provider
description: "Polar, Stripe, Dodo or Creem take the money for you and handle the sales tax. Your code is the same on each. Compare what they can do, and pick one."
kind: how-to
capability: billing
status: experimental
source: src/convex/billing/providers/index.ts
navigation:
  title: Overview
  icon: i-pixelarticons-store
---

A provider sells to your customers in its own name. It takes the card, pays the sales tax in each country, and sends the receipts. This is called a merchant of record.

One variable picks it:

```bash [.env.local]
BILLING_PROVIDER=polar # or stripe, dodo, creem
BILLING_ACCESS_TOKEN=your_test_token
```

Your catalog, your pages and your functions stay the same on all four.

## Which one

Start with [Polar](/docs/build/billing/providers/polar) unless you have a reason not to. It does everything on these pages, and it is the default. The other three are experimental.

| Pick | When |
|---|---|
| [Polar](/docs/build/billing/providers/polar) | You want pay-as-you-go, pauses until a date, or the provider that covers the most |
| [Stripe](/docs/build/billing/providers/stripe) | Your company already uses Stripe, or you want several currencies and promotions without Polar. Digital products only, and no pause |
| [Dodo](/docs/build/billing/providers/dodo) | You can't use Polar, and want pauses until a date and part refunds |
| [Creem](/docs/build/billing/providers/creem) | You need no gifts and no part refunds |

Compare their fees and the countries they pay out to on their own sites, as these change.

## Capabilities

What each can do here, from the code:

<!-- generated:provider-capabilities (pnpm docs:lookups, from src/convex/billing/providers/capabilities.ts) -->

| What | Polar | Stripe | Dodo | Creem |
|---|---|---|---|---|
| Trials (`trials`) | Yes | Yes | Yes | Yes |
| Pause a plan (`pause`) | Until a date | No | Until a date | Until resumed |
| Change a plan during its trial (`trialChanges`) | Yes | Yes | Yes | No |
| Who keeps a plan change that waits for the period to end (`scheduledChanges`) | The provider | The provider | The provider | Your backend |
| Refund from your app (`refunds`) | All or a part | All or a part | All or a part | All of it |
| Open an invoice from your app (`invoices`) | Yes | Yes | Yes | No, sent by email |
| Discounts (`discounts`) | From your catalog, and codes | From your catalog, and codes | Codes made in its dashboard | Codes made in its dashboard |
| Several currencies (`currencies`) | Yes | Yes | No | No |
| Gifts (`gifts`) | Yes | Yes | Yes | No |
| Bill usage past the credits (`meters`) | Yes | No | No | No |
| Products made by `billing sync` (`catalog`) | Yes | Yes | Yes | Yes |
| Features listed in its dashboard too (`features`) | Yes | No | No | No |
| Name filled in at checkout (`prefillName`) | Yes | No | Yes | No |
| Signs the return from checkout (`redirect`) | No | No | No | Yes |
| Deletes the customer with the account (`erasure`) | Yes | Yes | No | No |
| Sends a webhook again from your app (`replay`) | Yes | No | No | No |

Last checked on 2026-12-15 against each provider's own docs.

<!-- /generated:provider-capabilities -->

When a provider can't do something, the ready-made pages don't show it, and the server refuses it as `unavailable` with the reason `provider_unsupported`. In your pages, read `useBilling().capabilities`.

Gifts work on all but [Creem](/docs/build/billing/providers/creem#what-differs). Everything else works on all four: plans, packs, trials, credits, features, limits, the portal, plan passes, referrals, and the [withdrawal button](/docs/ship/compliance/subscriptions). Credits are kept in your own deployment, so they don't depend on the provider.

## Keys

Three variables connect your deployment to the provider:

| Variable | What it is |
|---|---|
| `BILLING_PROVIDER` | `polar` if you leave it out |
| `BILLING_ACCESS_TOKEN` | The provider's secret key. The test one in development, the live one in production |
| `BILLING_WEBHOOK_SECRET` | Proves that a webhook is real. `billing sync` sets it, except on Creem |

Send the first two to your deployment with `npx nuxt-backend env push`. Keep them together everywhere, also in your shell when you run a command for production. A command stops when it can't tell which provider the key belongs to.

## The webhook

Every provider tells your app about payments at the same address: `https://<your deployment>.convex.site/billing/events`. `npx nuxt-backend billing sync` sets it up on Polar, Stripe and Dodo. On Creem you add it in the dashboard.

## Before you can be paid

Each provider looks at your business before it sends you money. Start one or two weeks before your launch, and have these online first:

- your prices
- your terms, privacy notice and refund policy ([Legal pages](/docs/ship/compliance/privacy))
- the name and address of your company

## Change provider later

Your code doesn't change, but your customers do. People who already pay stay with the old provider until they subscribe again with the new one, because cards can't move. So choose before you launch if you can.

After the change, your app works with the new provider only:

- **A plan at the old provider** can't be changed, paused or canceled in your app. The call is refused as [`invalid_input` with `former_provider`](/docs/reference/backend/errors#invalid_input), and the message sends the person to the old provider's receipt email. You can also cancel it for them in that provider's dashboard.
- **The billing section says so.** It names the plan and the old provider, and sends people to the link in its receipts. With [`legal.contactPoints.users`](/docs/ship/compliance/moderation), or else `legal.contact`, set, it links to you too. There is no link to the old provider's portal, because your backend no longer has its key. In a page of yours, read `useBilling().former`.
- **People can subscribe again at once.** A plan at the old provider doesn't stand in the way of a new checkout. It isn't canceled by it either, and `<PricingTable>` says that above the plans. Ask them to cancel the old one, or do it for them.
- **Your app doesn't hear when the old plan ends.** The old provider's events no longer arrive, so the note stays after someone cancels there. Only a plan that was already set to end before the change loses its note by itself, on that date.

## Good to know

- **Ids are kept apart.** `billing.generated.ts` holds the ids of each provider, for test and for live. Commit it.
- **A plan change that can't be paid doesn't happen.** It is refused as `not_ready` with `payment_declined` (on Stripe `not_paid`), and the old plan stays.
- **A refund the provider won't make** is refused as `unavailable`: `refund_balance_low` when your balance there is too low, else `refund_refused`. Your log has its reason.

## Related

- [Set up billing](/docs/build/billing/setup): the next step after the account.
- [Define and sync your catalog](/docs/build/billing/catalog): what is created at the provider.
- [Develop on real sandboxes](/docs/test/sandboxes#billing-in-a-sandbox): try it without money.
- [Follow subscription law](/docs/ship/compliance/subscriptions): what stays your job.
