# The four providers

Checked against the code and the providers' docs on 2026-12-15. No cell has run on 0.7 yet. **proven**: the recipe ran on the sandbox against 0.6, on 2026-12-08. **documented**: the provider's docs say so, and nobody has run it here. **unknown**: neither.

## The grid

"yes" means that the app offers it on this provider, so the cell can pass.

| Flow | Polar | Stripe | Dodo | Creem |
|---|---|---|---|---|
| 1 Subscription checkout | yes | yes | yes | yes, no return to the site |
| 2 Credit purchase | yes | yes | yes | yes, no return to the site |
| 3 Portal | yes | yes | yes | yes |
| 4 Plan change | yes | yes | yes | up only: it schedules no change, so yearly to monthly is **refused** |
| 5 Cancel and reactivate | yes | yes | yes | yes |
| 6 Card update in the portal | yes | yes | yes | yes |
| 7 Failed renewal and recovery | yes, recipe documented | yes, recipe documented | yes, recipe proven | **unknown** how to make it fail |
| 8 Refund | yes | yes | yes | whole order only: a part is **refused** |
| 9 Duplicate and replay | yes, from the app | dashboard | dashboard | dashboard of a claimed store, with a new id |
| 10 Trial, trial to paid | yes | yes | yes | yes |
| 11 Early end of a trial | API | API | by date | API, if the store allows it |

A thing the capability table lacks is refused as `unavailable`, reason `provider_unsupported`. The table is in `src/convex/billing/providers/capabilities.ts`; where this file and it differ, the code wins and this file gets the fix.

`api` below is `node $P <provider> api`. `<sub>` is `subscriptionId` from `billingSubscriptions`. Times are ISO, UTC, with `Z`.

## Polar

- **Cards:** Stripe's test cards. Good `4242 4242 4242 4242`, second good `5555 5555 5555 4444`, declined `4000 0000 0000 0002`, fails at the next charge `4000 0000 0000 0341`. Any future date, any CVC.
- **Webhook:** `billing sync` makes the endpoint and stores its secret. A secret from before 2026-09-08 does not verify: the endpoint reads `uses_standard_webhook_signature: false`. Then `node $P polar cli env rotate BILLING_WEBHOOK_SECRET`.
- **Force a renewal** (documented): `api PATCH /v1/subscriptions/<sub> '{"current_billing_period_end":"<two minutes ahead>"}'`. Refused while `past_due`.
- **Recover:** update the card in the portal. Polar charges what is open at once.
- **Trial:** shorten with `'{"trial_end":"<five minutes ahead>"}'`, end with `'{"trial_end":"now"}'`. If the charge fails, the subscription stays `trialing`.
- **Replay:** the app's **Replay** button. Same id, so `duplicate`.
- **Mails:** Polar sends its own, the past-due one with a portal link.

## Stripe (Managed Payments)

- **Cards:** as Polar's. Take the card fields, not Link.
- **Webhook:** the secret is shown once, when the endpoint is made. With `STRIPE_WEBHOOK_SECRET` in `.env.sandbox` the script sets it. Without it, `billing sync` makes the endpoint and stores the secret, unless an endpoint for this URL exists already: then roll its secret in the dashboard.
- **The renewal card** is set in the portal only. The API refuses `default_payment_method` under Managed Payments.
- **Force a renewal** (documented): in the dashboard, the subscription, **Run simulation**, advance past the period's end. Or `api POST /v1/subscriptions/<sub> '{"trial_end":"<unix seconds, five minutes ahead>","proration_behavior":"none"}'`: the row reads `trialing` until then. A renewal invoice waits about an hour as a draft: `api POST /v1/invoices/<in>/finalize`, then `/pay`.
- **Recover:** the good card in the portal, then pay the open invoice there.
- **Trial:** `'{"trial_end":"<unix seconds>"}'`, or `'{"trial_end":"now"}'`.
- **Resend:** dashboard, the event, **Resend** (15 days). Same event id, so `duplicate`.
- **Mails:** a sandbox sends no receipt by itself.

## Dodo

- **Cards:** good `4242 4242 4242 4242`, declined `4000 0000 0000 0002`, both `06/32`, CVV `123`. Fails at the next charge: `4000 0000 0000 0341`, `12/34`, `123`.
- **The card form** is an iframe. Use **Test Card → AutoFill**; else click by screenshot coordinates and type with the keyboard.
- **Webhook:** `billing sync` makes the endpoint and stores its secret.
- **Force a renewal** (proven): `api PATCH /subscriptions/<sub> '{"next_billing_date":"<two minutes ahead>"}'`. It charges within seconds.
- **Failing card:** portal, **Add Payment Method**. **Recover** (proven): choose the good card, **Confirm Changes**. Dodo's `on_hold` is our `past_due`.
- **Trial:** no field for its end. The renewal call above ends it, so flows 10 and 11 are the same call: give `trial-a` its whole day if you can.
- **Resend:** the webhook's **Logs** tab, **Replay**. Whether the id stays is not documented: write down what you see.

## Creem

- **Cards:** good `4111 1111 1111 1111`, declined `4507 9900 0000 0028`, no funds `4507 9900 0000 0010`. Any future date, any CVV. Take a screenshot before each field.
- **The store:** `node $P creem store` makes one without an account and keeps its key and claim token in `.env.sandbox`. It lives seven days. Until a person claims it at creem.io/claim, it has no dashboard and its buyers get no mail.
- **Webhook:** `billing sync` does not make it. Without `CREEM_WEBHOOK_SECRET` in `.env.sandbox`, the script's `switch` does, and keeps the secret there.
- **No return to the site:** Creem refuses a return address with a port on any host but `localhost`, so the buyer stays on its page. Open `/playground/pricing` by hand. To test the signed return, browse the dev server at `http://localhost:<port>`.
- **Plan change** (proven): Creem refunds the whole month and charges the whole year. Expect both orders, and 4,800 plan credits. Back to monthly is not offered, and the call is refused (`provider_unsupported`): skip **Cancel the change**.
- **Refund:** answers `pending`. The rows move when `refund.created` arrives.
- **Trial** (proven with the trial on the product; from the app's checkout it never ran): `api POST /v1/subscriptions/<sub>/end-trial`. 403 `trial_early_end_disabled` means that Creem's support must turn it on; 409 `trial_ending_soon` means wait.
- **Force a renewal:** no call for it. End a one-day trial instead. For flow 7, put the declined card in the portal during a trial, then end the trial: a refusal may leave the trial as it was. If so, the cell is `not run`.
- **Resend:** the dashboard's Developers section. It makes a new id, so the row reads `ok` and the counts must hold. A delivery older than 24 hours is tallied `stale`. On an unclaimed store there is nothing to press: the cell is `not run`.

## Bugs of the last run, to look for again

- Dodo: a card update made an order of 0 and a fresh 400 credits (flow 6).
- Dodo: one failed renewal, two `past_due` effects (flow 7). A trial that was read from `next_billing_date` (flow 10).
- Creem: no subscription row right after the checkout (flow 1). "On trial" after an early end (flow 11).
- All but Polar: a red banner in Settings. Creem: an **Invoice** button, though it has no invoice link.
