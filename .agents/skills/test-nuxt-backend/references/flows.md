# The eleven flows

In run order, for one provider. `buyer` does 1 to 9. The catalog: Free 30 credits a month; Studio $12 a month with 400 credits, $120 a year with 4,800 at once; packs of 100 ($5) and 500 ($20).

How credits move, the same on all four providers:

- Only a paid order grants. A plan's grant replaces the plan's grant before it; a pack's stays on top.
- A failed renewal grants nothing and takes nothing. The credits and the feature stay while the row is `past_due`.
- A plan that ends takes its own credits with it. The workspace returns to Free.

Where the evidence is:

| Table | Read |
|---|---|
| `billingSubscriptions` | `status`, `cancelAtPeriodEnd`, `currentPeriodStart`, `currentPeriodEnd`, `trialEnd`, `pendingChange` |
| `billingOrders` | `reason`, `amount`, `currency`, `status`, `refundedAmount` |
| `billingReversals` | `kind`, `status`, `amount`, `counted` |
| `billingCreditGrants` | `source`, `amount`, `orderId`, `closed`, `revoked`, `takenBack` |
| `billingEntitlements` | `meters[].balance`, the balance the pages show |
| `billingEffects` | `effectId`, `status`: what the change owed, each once |
| `webhookDeliveries` | `service` (`billing`), `type`, `deliveryId`, `outcome`, `note` |
| `webhookTallies` | `service`, `outcome`, `count`, `deliveryId` of the latest: one row for all duplicates, one for all bad signatures |
| `auditEvents` | `type`, `actorId`, `targetId`: who did it |

Every flow also leaves no `handler_error`, `unreadable` or `refused` delivery. A **notice** is a line at `/playground/notifications`. The app mails nothing for a payment: receipts and payment mails are the provider's own, and `pnpm cli email inbox` does not show them. Look for one in the provider's dashboard, and only where `providers.md` says that a sandbox sends it.

## 1. Subscription checkout

1. `/playground/pricing`, monthly, **Subscribe** on Studio. Pay on the provider's page with its good card.
2. With the spare person, try the declined card: the page refuses, and no order appears.

**Proof:** one subscription `active`; one order of 1200, plus tax where the provider adds it; one open plan grant of 400, Free's 30 closed; balance 400. Back on the site, "Finishing your purchase…" gives way to Studio. Notices "A subscription started" and "Payment received". The declined one has no order and no grant.

## 2. Credit purchase

**Top up** with 100 credits on the same page.

**Proof:** one more order of 500; one `pack` grant of 100 with that `orderId`; balance 500; notice "Payment received". The subscription has not changed.

## 3. Portal

`/playground/settings`, **Manage billing**. Come back with the portal's own link.

**Proof:** the portal shows this buyer's subscription and orders, and nobody else's. For a person who never paid, the portal is not offered or is refused (`not_ready`, reason `no_customer`), and `billingCustomers` gets no row.

## 4. Plan change

1. Settings, **Change plan**, yearly, **Confirm switch**.
2. Back to monthly, the same way.
3. **Cancel the change**.

**Proof:**

1. The same subscription id on the yearly product; an order for the difference; a plan grant of 4,800 in place of the 400; balance 4,900 with the pack.
2. `pendingChange` is set for the paid year's end, and Settings reads "switches to … on …". No order, and the balance stays.
3. `pendingChange` is empty again; "The plan change is canceled."

## 5. Cancel and reactivate

Settings, **Cancel plan**, **Cancel my plan**, **Confirm cancellation**. Then **Keep plan**.

**Proof:** `cancelAtPeriodEnd` turns true, then false. `status` stays `active`, and the balance does not move. Settings reads "Cancels at period end" in between. Notice "A subscription was canceled". The provider's own subscription agrees (`api GET`).

## 6. Card update in the portal

In the portal, add a good card again (the second one, where `providers.md` has two) and make it the one that renews.

**Proof:** the provider holds the new card for the subscription. In the app nothing else moved: **no new order, no new grant, the same balance**.

## 7. Failed renewal and recovery

1. In the portal, make the card that fails at the next charge the one that renews.
2. Force a renewal (`providers.md`).
3. Open `/playground/settings` and follow its **Update payment method**. Put the good card back and pay what is open.

**Proof, failed:** `status` `past_due`, one `past_due` effect and one notice "A payment failed"; Settings reads "Payment failed"; no paid order, no new grant, the balance as before.

**Proof, recovered:** `status` `active`, one paid order for the new period, one plan grant that replaces the old one. The notice in Settings is gone.

## 8. Refund

The pack order of flow 2, as the admin. There is no button for it, so call the function from the page. Sign in again if the last sign-in is more than ten minutes old.

```js
const provides = document.querySelector('#__nuxt').__vue_app__._context.provides
const client = Reflect.ownKeys(provides).map(key => provides[key]).find(value => typeof value?.action === 'function')
await client.action({ [Symbol.for('functionName')]: 'backend:refundOrder' }, { orderId: '<orderId>', reason: 'customer_request' })
```

1. As the buyer: refused, `forbidden` (`admin_only`).
2. As the admin, with `amount: 200`: a part of the order. Creem refuses it.
3. As the admin, without `amount`: the rest.

**Proof:** one `billingReversals` row per refund; a `billing.refund_issued` row in `auditEvents` with the admin as `actorId`; the order goes `partially_refunded`, then `refunded`, `refundedAmount` 500 in all; the pack's credits leave the balance in the same share, 100 in all; notice "An order was refunded". The plan has not changed. The same call again is refused (`invalid_input`, field `amount`), and moves nothing.

## 9. Duplicate and replayed webhook

Pick the delivery of the pack's payment in `/playground/admin`, tab **Webhooks**. Note the number of orders and grants, and the balance.

1. Press **Replay**. On Polar the page answers "The provider will send it again." On the other three it is refused: the provider offers it in its dashboard only.
2. On those three, resend the same event from the dashboard (`providers.md`).

**Proof:** no new row in `webhookDeliveries`. The `webhookTallies` row of `billing` with outcome `duplicate` has this `deliveryId`, and its `count` is one more (1 after a quiet spell). Orders, grants, balance and notices are as before. Where the provider gives a resend a new id, `webhookDeliveries` gets a row that says `ok`, and nothing else moves.

## 10. Trial start and trial to paid

Put the trial back, one day long, and let the dev server push it:

```ts
// website/backend/billing.catalog.ts, in `studio`
trial: { interval: 'day', count: 1 },
```

1. As `trial-a`, Studio monthly: the card reads "1-day free trial". Check out.
2. Move the trial's end a few minutes ahead (`providers.md`), or wait out the day.
3. In Settings, **Create workspace**, and start a checkout of Studio from the new one.

**Proof, started:** `status` `trialing`, `trialEnd` set, nothing charged; a `billingTrials` row with `used` true; Settings reads "On trial". Write down the balance: a provider that sends a zero order for a trial grants with it, one that sends none does not.

**Proof, paid:** `status` `active`; one order of 1200; one open plan grant of 400, so 400 plan credits and not 800.

**Proof, once:** the provider's page offers no trial there and asks for the full price. Leave it unpaid.

## 11. Early end of a trial

As `trial-b`, start the trial, then end it now with the provider's call. The app has no function for this.

**Proof:** the same as "paid" above, within a minute, long before the first `trialEnd`. Settings no longer reads "On trial". One charge, one order, one grant.
