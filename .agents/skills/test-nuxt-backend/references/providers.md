# The four providers

Ran on the code of 0.8 on 2026-12-29: every flow on all four, but a resend asked of the provider (9), flow 7 on Creem, and the disputes on Dodo and Creem. **proven**: the recipe ran on the sandbox here. **documented**: the provider's docs say so, and nobody has run it here. **unknown**: neither.

On every provider:

- **A card form** is an iframe: click a field by its position on a screenshot, then type with the keyboard. Stripe's takes a click by element reference too. Select-all does not clear a field: reload to enter another card.
- **A refund** has no button and goes through `backend:refundOrder`, as an administrator who signed in within the last minutes (`reauthentication_required` otherwise). It needs a `reason` from the action's own list, such as `customer_request`.
- **Referrals:** all `delivered+…` addresses are one mailbox to the app, so none can invite another. Take the referrer's link from someone in the sample data (`npm run sample` in `templates/panels`).
- **`stay30`** is offered to someone who cancels, and only with `withdrawal` off in `templates/panels/backend/backend.ts`.
- **`billing check`** sends a delivery with a false signature on purpose: the `invalid_signature` tally it leaves is its own.
- **A dispute**: buy a pack with the provider's dispute card. The order reads `disputed` within seconds and the pack's credits leave.

## The grid

"yes" means that the app offers it on this provider, so the cell can pass.

| Flow | Polar | Stripe | Dodo | Creem |
|---|---|---|---|---|
| 1 Subscription checkout | yes | yes | yes | yes, no return to the site |
| 2 Credit purchase | yes | yes | yes | yes, no return to the site |
| 3 Portal | yes | yes | yes | yes |
| 4 Plan change | yes | yes | yes | yes: our backend keeps the ones that wait. None in a trial or with a discount |
| 5 Cancel and reactivate | yes | yes | yes | yes |
| 6 Card update in the portal | yes | yes | yes | yes |
| 7 Failed renewal and recovery | yes | yes | yes | **not run**: its test mode cannot make one |
| 8 Refund | yes | yes | yes | whole order only: a part is **refused** |
| 9 Duplicate and replay | yes, from the app | dashboard | dashboard | dashboard of a claimed store, with a new id |
| 10 Trial, trial to paid | yes | yes | yes | yes |
| 11 Early end of a trial | API | API | by date | API, if the store allows it |

A thing the capability table lacks is refused as `unavailable`, reason `provider_unsupported`. The table is in `src/convex/billing/providers/capabilities.ts`; where this file and it differ, the code wins and this file gets the fix.

`api` below is `node $P <provider> api`. `<sub>` is `subscriptionId` from `billingSubscriptions`. Times are ISO, UTC, with `Z`.

## Polar

- **Cards:** Stripe's test cards. Good `4242 4242 4242 4242`, second good `5555 5555 5555 4444`, declined `4000 0000 0000 0002`, fails at the next charge `4000 0000 0000 0341`, disputed `4000 0000 0000 0259`. Any future date, any CVC. A dispute is lost with `api POST /v1/disputes/<id>/accept`; only the dashboard can counter one.
- **Several workspaces of one person** are several customers at Polar, of type `team`, each with the person as its owner.
- **The checkout** keeps its country in a list of its own: open it, scroll to the entry and click it. Typing the name lands in another field. The price includes the tax, so an order's `amount` is the price.
- **Webhook:** `billing sync` makes the endpoint and stores its secret. A secret from before 2026-09-08 does not verify: the endpoint reads `uses_standard_webhook_signature: false`. Then `node $P polar cli env rotate BILLING_WEBHOOK_SECRET`.
- **Force a renewal** (proven): `api PATCH /v1/subscriptions/<sub> '{"current_billing_period_end":"<two minutes ahead>"}'`. The period moves at once, and the order and its charge come about fifteen minutes later. Refused while `past_due`. After a plan change, take a subscription that never had the target plan: the shortened period leaves the old order paid until its real end, so the renewal grants nothing new.
- **Another card:** added in the portal, it becomes the subscription's by itself.
- **Recover** (proven): **Retry payment** in the portal, with a saved card or another one.
- **Second plan** (proven 2026-12-29): two checkouts opened before either is paid. The second is canceled and refunded whole within seconds. With one plan running, Polar itself refuses to pay another. Its portal has no Resubscribe.
- **Change plan in the portal** lists every plan of the organization, the ones outside the catalog too. Under the organization's `prorate` setting a dearer plan starts with no order, and its extra credits never come: `doctor` says which setting to take.
- **Trial:** shorten with `'{"trial_end":"<five minutes ahead>"}'`, end with `'{"trial_end":"now"}'` (proven: one order at once). If the charge fails, the subscription stays `trialing`.
- **Plan changes on trial** (proven 2026-12-30): a free one starts `current_period_start` anew and counts `trial_end` again from `trial_start`, which stays. One that ends the trial goes out with `"trial_end":"now"` and is charged within seconds. With 0341 it answers 402 and changes nothing. Without that field Polar calls the new plan `active` at once and charges 15 minutes later.
- **Replay:** the app's **Replay** button, on a deployment that Polar reaches. The events of `listen` belong to no endpoint, so there Polar answers 404. Same id, so it answers `Already processed` and the counts hold (`api GET "/v1/webhooks/deliveries?endpoint_id=<endpoint>"` shows it).
- **Overage:** only what a spend takes past the balance reaches Polar's meter, as one event (`api GET "/v1/events/?customer_id=<customer>"`).
- **Mails:** Polar sends its own, the past-due one with a portal link.

## Stripe (Managed Payments)

- **Cards:** as Polar's, but for the dispute: `4061 2199 4639 3810`. Win it with `api POST /v1/disputes/<id> '{"evidence":{"uncategorized_text":"winning_evidence"},"submit":true}'`. Take the card fields, not Link.
- **The Pay button** stands lower on the checkout of a pack than on a plan's: take a screenshot of each.
- **Webhook:** the secret is shown once, when the endpoint is made. With `STRIPE_WEBHOOK_SECRET` in `.env.sandbox` the script sets it. Without it, `billing sync` makes the endpoint and stores the secret, unless an endpoint for this URL exists already: then roll its secret in the dashboard.
- **The renewal card** is the plan's own: in the portal, **Change payment method** on the plan. The wallet's default does not change it, and the API refuses `default_payment_method` under Managed Payments.
- **Force a renewal** (the API call is proven, and adds a `subscription_update` order of 0): in the dashboard, the subscription, **Run simulation**, advance past the period's end. Or `api POST /v1/subscriptions/<sub> '{"trial_end":"<unix seconds, five minutes ahead>","proration_behavior":"none"}'`: the row reads `trialing` until then. A renewal invoice waits about an hour as a draft: `api POST /v1/invoices/<in>/finalize`, then `/pay`.
- **A whole month or year** (proven): a test clock. Make the clock and a customer on it with `api`, append one `billingCustomers` row for the workspace with `npx convex import --append` (this machine only), check out, then `api POST /v1/test_helpers/test_clocks/<clock>/advance`.
- **Recover** (proven): the portal shows **Pay now** first. Paying there keeps the old card on the plan.
- **Trial:** `'{"trial_end":"<unix seconds>"}'`, or `'{"trial_end":"now"}'`.
- **Resend:** dashboard, the event, **Resend** (15 days). Same event id, so `duplicate`. With `listen` (proven): a temporary wrapper in `templates/panels/backend/http.ts` that answers 503 once the backend has handled the event makes the listener post the same one again.
- **Tax** is added by the country Stripe sees the buyer in. From France, Studio's order reads 1440 for the catalog's 1200, and a pack's 600 for 500.
- **Mails:** a sandbox sends no receipt by itself.

## Dodo

- **Cards:** good `4242 4242 4242 4242`, declined `4000 0000 0000 0002`, both `06/32`, CVV `123`. Fails at the next charge: `4000 0000 0000 0341`, `12/34`, `123`.
- **The checkout** has four layouts (a first plan, a plan after a failed one, a plan for a customer who paid, a pack) and locks the email field: take a screenshot of each. It charges in the buyer's currency (EUR for a catalog in USD), the tax on top of the price, so an order never reads the catalog's amount.
- **A declined card** sends the buyer back to the app, with `status=failed` in the address.
- **Webhook:** `billing sync` makes the endpoint and stores its secret.
- **Force a renewal** (proven): `api PATCH /subscriptions/<sub> '{"next_billing_date":"<two minutes ahead>"}'`. The dates move within seconds, the charge follows 20 to 45 seconds later. A plan change charges 17 to 55 seconds after the app's call: read the payment before you believe the page, and give a declined card (0341) that long too.
- **Failing card:** portal, **Add Payment Method**. **Recover** (proven): choose the good card, **Confirm Changes**. Dodo's `on_hold` is our `past_due`.
- **Trial:** `trial_end` is its end, on the API and in every webhook, `null` for a plan sold without one. A paid plan change sets it to the moment of the call; a free or a declined one leaves it. `trial_period_days` stays above 0 on a trial that ran out, and `previous_billing_date` moves on every plan change, also on one that is declined: neither says that anything was paid. The renewal call above ends a trial, so flows 10 and 11 are the same call: give `trial-a` its whole day if you can.
- **Plan changes on trial** (proven): monthly to yearly, which charges nothing and keeps the trial, then a dearer plan without a trial, which charges the whole price and ends it. Try the second with 0341 before the good card, and read the balance after each.
- **Resend:** the webhook's **Logs** tab, **Replay**. Whether the id stays is not documented: write down what you see.

## Creem

- **Cards:** good `4111 1111 1111 1111`, declined `4507 9900 0000 0028`, no funds `4507 9900 0000 0010`. Any future date, any CVV. The page has two steps: name, then **Continue to payment**. A decline keeps the buyer there with a message, and leaves no row. The price includes the VAT, so an order's `amount` is the price.
- **The store:** `node $P creem store` makes one without an account and keeps its key and claim token in `.env.sandbox`. It lives seven days. Until a person claims it at creem.io/claim, it has no dashboard and its buyers get no mail.
- **Webhook:** `billing sync` does not make it. Without `CREEM_WEBHOOK_SECRET` in `.env.sandbox`, the script's `switch` does, and keeps the secret there.
- **No return to the site:** Creem refuses a return address with a port on any host but `localhost`, so the buyer stays on its page. Open `/pricing` by hand. To test the signed return, browse the dev server at `http://localhost:<port>`.
- **Plan change, monthly to yearly** (proven): Creem refunds the whole month and charges the whole year. `subscription.paid` comes first and still names the old plan and period; `subscription.update` follows in two to four seconds. Where we read the subscription before Creem moved it, our answer is a 503, and the credits arrive with the next delivery, 30 seconds later. Expect both orders, and 4,800 plan credits. Back to monthly waits in our own records, so Creem shows nothing of it: check `pendingChange` in the settings page, then **Cancel the change**. The change itself runs in the last hour of the year. The backend reads the subscription from Creem first, so moving the date in our row alone does not start it.
- **Plan change at the same interval** (proven 2026-12-29): a dearer plan is charged the difference and the period stays. A cheaper one with `proration-none` charges nothing before the renewal.
- **Plan changes Creem refuses** (proven 2026-12-29): any in a trial (`subscription_not_active`), and any with a discount on the subscription (`subscription_has_active_discount`), even one for the first payment only. The app says `trial_running` and `discount_active`.
- **Refund** (proven): answers `pending`. The rows move when `refund.created` arrives, within seconds. A part is refused (`provider_unsupported`).
- **A delivery that was refused** comes again after 30 seconds, 5 minutes, 30 minutes and 6 hours: fix the cause, and the purchase arrives by itself (proven).
- **Trial** (proven, from the app's checkout): it starts with an order of 0 and the plan's credits. End it with `api POST /v1/subscriptions/<sub>/end-trial`. 403 `trial_early_end_disabled` means that Creem's support must turn it on; 409 `trial_ending_soon` means wait.
- **Force a renewal:** no call for it. End a trial instead. Flow 7 is `not run` (tried 2026-12-29): the portal refuses the no-funds card and keeps the old one, also after the declined card, and a trial does not start with either.
- **Card update** (flow 6): the portal saves the good card with another expiry and still shows the old one, and no event comes. Creem publishes one good card, so a real change cannot be seen: `not proved`.
- **Resubscribe in the portal** (proven 2026-12-29): only an ended plan has the button. One set to end shows **Resume**, and one taken again already shows **View new subscription**. The button opens a checkout of Creem's own and copies the old subscription's metadata, with `resubscribed_from_subscription_id` beside it. Try it three times. With no plan running, the plan starts like any other, and its order has no `digitalConsentAt`. With another plan running, the new one is canceled and refunded within seconds, and the credits of the first stay. With that other plan ended at Creem, and its `subscription.canceled` held back by a wrapper that answers 503 (as for Stripe's resend), the new one stays, and nobody is told that a plan ended.
- **Resend:** the dashboard's Developers section. It makes a new id, so the row reads `ok` and the counts must hold. A delivery older than 24 hours is tallied `stale`. On an unclaimed store there is nothing to press: the cell is `not run`.

## Bugs of the last run, to look for again

- Dodo: a card update made an order of 0 and a fresh 400 credits (flow 6).
- Dodo: one failed renewal, two `past_due` effects (flow 7). A trial that was read from `next_billing_date` (flow 10).
- Dodo: a paid plan change still "On trial" (flow 10). "The plan is now …" before the charge, also when it is declined (flow 4). A cheaper plan at once for someone on a plan the catalog doesn't name.
- Polar: a switch that ends a trial, called done 15 minutes before its charge (flow 4).
- Creem: no subscription row right after the checkout (flow 1). "On trial" after an early end (flow 11).
- All but Polar: a red banner in Settings. Creem: an **Invoice** button, though it has no invoice link.
