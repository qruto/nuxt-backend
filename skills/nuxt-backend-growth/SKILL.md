---
name: nuxt-backend-growth
description: Growing a Nuxt app on nuxt-backend. Launch phases with a waitlist and invites, catalog promotions, server-minted discounts, campaign links, plan passes, referrals and gifts, guiding people to their first result, lifecycle email and announcements, the cancel flow and win-back, and measuring the funnel and revenue. Use when opening sign-up in phases, adding an offer, a referral or a gift, an onboarding checklist, a lifecycle or announcement email, a cancel flow, or growth metrics. Read the nuxt-backend core skill first.
---

# nuxt-backend: growth

Launching, offers, engagement and the numbers. The `nuxt-backend` core skill
holds the rules every change follows; plans, checkout and credits are in
`nuxt-backend-billing`, and sending email in `nuxt-backend-email`.

Everything here is a key of `defineBackend` in `backend/backend.ts`, and the packaged functions are
`api.backend.*`. An app has no `backend/access.ts`, `backend/waitlist.ts` or `backend/audit.ts`.

## Rules

- **Declare offers, apply them on the server.** A promotion lives in the catalog; a discount
  your server mints never reaches the client as a code it can reuse.
- **Store nothing on a device.** An offer travels in the link, and an explicit step on the page
  claims it.
- **Show the real terms.** The end date and the limits the billing provider enforces, never a
  countdown it doesn't.
- **Ask before marketing.** Anything that promotes goes under a topic people joined, with an
  unsubscribe link and the postal address. No offer goes into a code, an invitation or a receipt.

## Launch

- Without `access`, anyone signs up. `access: { phases: ['early-access', 'invite-only', 'public'],
  domains: ['panels.example'] }` closes the app; it starts in the first phase listed. An
  administrator changes the phase in the Access tab, not in code.
- On a new closed deployment, run `npx nuxt-backend doctor --fix` to admit yourself before you sign in.
- Never close sign-up with `canSignIn`: it also refuses invited people and gift recipients.
- `useAccessPhase()` on the landing page, `<WaitlistForm>` in `early-access`. The waitlist's settings are
  `access: { waitlist: { questions, boost, place } }`.
- Joining the waitlist is not consent to marketing. Only people who ticked launch news may get it.
- From server code: `backend.access.invites.create(ctx, { label, maxUses, expiresAt })`, and
  `backend.access.admit(ctx, { emails, label })`, which sends no email. Call them from `admin` functions.
- Links for members: `export const { getMemberTicket, issueMemberTicket } = backend.access.memberTickets({ … }).api`
  in `backend/backend.ts`, then `useMemberTicket()`.

## Offers

- A promotion is an entry of the catalog's `discounts`: `percentOff` or `amountOff`, `duration` (`'once'`, `'forever'` or
  `{ months }`), `products`, `code`, `perCustomer`, `maxRedemptions`, `endsAt`. Push it with `npx nuxt-backend billing sync`.
  It needs Polar; on another provider, make the code in its dashboard and pass `discountCode`.
- New terms get a new key, and `retired: true` ends the old one. Never move `endsAt` later to keep an offer going.
- Show it with `<PricingTable discount="launch" />`, or `checkout({ plan: 'studio' }, { discount: 'launch' })`.
- For some customers only, leave out `code` and choose in `billing: { checkoutDiscount }`. For someone who already pays,
  `backend.billing.applyDiscount(ctx, { entityId, discount })`: it checks nobody, so decide and record who gets it first.
- A campaign link is `/pricing?discount=CODE&utm_source=…`. On your own page, pass `useCampaign().checkoutOptions` on.
- Gifts: `/gifts`, `<GiftForm>`, or `useGifts().send('credits500', { recipientEmail })`. Limit them with
  `billing: { canGift, giftLimit }`. A cancel needs `withReauthentication`. Every provider but Creem.
- A plan for a while: `gift: { months: [1, 3, 12] }` on a plan, or `trial: { interval: 'day', count: 14, pass: true }` for
  every new workspace. Both need a free plan.
- Referrals: `referrals: { rewards, hold, caps }` in `defineBackend`, then `<ReferralCard />`. There is no
  `backend/referrals.ts`. Rewards are discounts, credits or months, never money.
- Save offers: `billing: { lifecycle: { saveOffers: { too_expensive: { discount: 'stay30' } } } }`. The server makes one
  offer a year at most, and both answers must look the same.

## Engage

- Activation: `defineActivation([...])` from `nuxt-backend/events`, three to seven tasks, then
  `events: { checklist, activation: 'app.…' }` and `<ActivationChecklist />`. A task ticks when the server
  records its event, never on a click.
- The first run is `/welcome`. Add steps with a page at that path and slots of `<OnboardingFlow>`.
- Ready-made emails: `email: { topics, lifecycle: { welcome: true, winBack: { topic: 'offers' } } }`, then
  `npx nuxt-backend email sync`. Nothing is sent before the sync.
- `firstResult` and `activationNudge` hear only `backend.email.automations.track(ctx, { event, userId })`,
  not events on the activity trail.
- An email that follows a billing event goes only to people who joined its topic. A topic with
  `subscribedByDefault: true` doesn't count.
- A series of your own: `backend.email.defineSequence({ args, steps: [{ after, email }] })`, exported from
  `backend/backend.ts` and started in `hooks: { 'user:created' }` with `backend.workflows.start`. Set `topic` on
  each marketing email. Don't add, remove or move a step while people are in the series: export a new one.
- News goes out from the Announcements tab. `backend.email.broadcasts` ignores test mode and adds no way
  out: pass a `topicId`, put `{{{RESEND_UNSUBSCRIBE_URL}}}` and the postal address in the HTML, and keep it
  in an `internalAction`.

## Measure

- The funnel is in the admin console, Analytics, Growth. Name the moment the app becomes useful with
  `events: { activation: 'app.strip_published' }` and record that event.
- `<HowDidYouHear>` asks once where people came from; `utm_` tags are read from the address.
- Revenue is beside it: Analytics, Revenue. In code, `api.backend.getAdminRevenue`, for administrators only.

## Tasks

<!-- generated:tasks -->
- [Share campaign links](https://nuxt-backend.dev/docs/build/growth/offers/campaign-links): A link to your pricing page that gives a discount and tells you which newsletter, post or partner brought the customer. Nothing is stored on their device. Reach for `useCampaign()`.
- [Gift a plan as a pass](https://nuxt-backend.dev/docs/build/growth/offers/plan-passes): Give someone a paid plan for a while, without a card and without a renewal. People can buy one for a friend, or every new workspace can start with one. Experimental. Reach for `useGifts()`.
- [Run a referral program](https://nuxt-backend.dev/docs/build/growth/offers/referrals): Give each person a link to share. When a friend signs up and pays, both get a reward from your catalog: a discount, credits or free months.
- [Send, receive and manage gifts](https://nuxt-backend.dev/docs/build/growth/offers/gifts): Let someone buy credits or a plan for a friend, by email. The buyer pays and can change or cancel it, and the friend signs in and takes it for free. Reach for `useGifts()`.
- [Run a promotion](https://nuxt-backend.dev/docs/build/growth/offers): Write a discount in your catalog: 20% off for three months, or a price only your early users get. Show its real terms, and apply it at checkout or to someone who already subscribes. Reach for `nuxt-backend/billing`.
- [Guide people to their first result](https://nuxt-backend.dev/docs/build/growth/engage/activation): A new account is an empty app. A short welcome asks what you need to know, and a checklist leads people to the moment your app becomes useful.
- [Send lifecycle emails](https://nuxt-backend.dev/docs/build/growth/engage/lifecycle-emails): Write to people at the moments that matter: a welcome, a tip after a quiet day, a notice before a trial ends. Turn on ready-made emails, or write a series of your own in code. Reach for `nuxt-backend/data`.
- [Announce product news](https://nuxt-backend.dev/docs/build/growth/engage/announcements): Tell people about a release from the admin console: a notice in your app that they can dismiss, and, if you like, an email to everyone who opted in. Reach for `nuxt-backend/email`.
- [Handle cancellations and win people back](https://nuxt-backend.dev/docs/build/growth/engage/cancel-flow): Ask why someone leaves, make one fair offer that fits the answer, and let them go in one step if they want to. Write again later to those who agreed. Reach for `useBilling()`.
- [Measure growth](https://nuxt-backend.dev/docs/build/growth/measure): See where people come from and where you lose them, from the waitlist to the first payment, and what you earn. Your own deployment counts it, without cookies and without another service. Reach for `nuxt-backend/auth`.
<!-- /generated:tasks -->

## The API

Growth uses the billing, email and auth APIs: their task skills' `references/api.md` list the
names. The docs: https://nuxt-backend.dev/docs/build/growth.
