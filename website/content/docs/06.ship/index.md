---
title: "Ship to production"
description: "Take your app live with one command, check production with doctor and a launch checklist, and see what protects your app and which laws apply to it."
kind: how-to
capability: hosting
source: src/cli/posture.ts
related:
  - /docs/ship/deploy
  - /docs/ship/security
  - /docs/operate
navigation:
  title: Overview and checklist
  icon: i-pixelarticons-compass
---

This tab takes your app from your machine to real people. Two commands do most of the work:

```bash
npx nuxt-backend deploy         # sets up production
npx nuxt-backend doctor --prod  # says what is still missing
```

## The way to launch

1. **Open the accounts** you need: [Convex](/docs/build/data/convex) for the backend, a host such as [Vercel](/docs/ship/deploy/vercel), [Resend](/docs/build/email/resend) for email, and a [billing provider](/docs/build/billing/providers) if you sell something. Start two weeks early, because a billing provider reviews your business first.
2. **Deploy.** [One command](/docs/ship/deploy) sets up production. You can run it again whenever you have the next key.
3. **Check the law.** Put your [privacy notice and terms](/docs/ship/compliance/privacy) online, and look up [what else](/docs/ship/compliance) your app needs.
4. **Go through the [checklist](#prepare-for-launch).** The command checks what it can reach. The list has the rest.
5. **Open the app** to everyone, or [in groups](#launch-from-a-waitlist).

Afterwards, [Operate](/docs/operate) helps you run it: errors, backups, switches and new versions.

## Prepare for launch

Before you open to real people, run the command that checks production for you:

```bash
npx nuxt-backend doctor --prod
```

Then go through [the list](#the-list) of what no command can see.

Each thing the command checks is a **finding** with a name, such as `site-https`. A `fail` means you shouldn't launch yet. A `warn` asks you to look. [Diagnostics](/docs/reference/cli/diagnostics) says how to fix each one.

### What `--prod` fails on

On your machine, a missing key is fine: without an email key, for example, sign-in codes print in the terminal. In production the same gap breaks your app. These findings escalate from `warn` to `fail` under `--prod`:

| Finding | What is wrong |
|---|---|
| `deployment-backend-environment` | `BACKEND_ENVIRONMENT` is missing, `development` or `preview`, so providers stay in test mode. `env push --prod --yes` sets it |
| `email-transport`, `deployment-email-api-key` | No email key. Nobody gets a sign-in code |
| `email-webhook-secret`, `deployment-email-webhook-secret` | Email events are refused, so a status never moves past `sent` |
| `billing-access`, `deployment-billing-access-token` | No billing token. Nothing can be bought |
| `billing-customer-mapping` | Your customers belong to another account at the provider than your token does |
| `billing-adapter-ids` | On Stripe, Dodo or Creem, something in your catalog has no live id |
| `billing-adapter-token` | The Stripe or Creem key in your shell is a test key, or a live one where billing runs in test mode. Production's own key is never read, so set it in your shell for this check |
| `billing-webhook-secret`, `deployment-billing-webhook-secret` | Payment events are refused |
| `email-webhook-route`, `billing-webhook-route` | The webhook's address answers `503`, something unexpected, or nothing |
| `billing-webhook-enabled`, `email-webhook-enabled` | The provider turned the webhook off after too many failures. `doctor --fix` turns it on again |
| `deployment-ai-gateway-api-key` | Your app calls a model, and has no gateway to reach it through |
| `ai-spend-limit` | A public demo has no daily AI limit, so every AI call is refused |
| `deployment-content-safety-endpoint`, `deployment-content-safety-key`, `deployment-second-opinion-key` | A moderation provider has no key, so all content it should check is refused |
| `ai-moderation-providers` | Images are checked without a match against known abuse material, or outside the EU although you asked for the EU |
| `deployment-provenance-private-key`, `deployment-provenance-certificate` | Generated images can't be signed ([Label AI-generated content](/docs/build/ai/provenance#the-signing-key)) |
| `protection-guest-jobs` | Guests may start a job, but `PROTECTION_PROOF_SECRET` is missing, so each is refused |
| `account-deletions` | An account is still there more than a day after its deletion date. Run `npx nuxt-backend doctor --fix --prod --yes` |
| `storage-bucket` | Only some of the four `STORAGE_` names are set, so [large files](/docs/build/data/files/large-files) don't go to your bucket |
| `api-overrides` | Your `backend.ts` replaces a packaged function, and `api.lock.json` doesn't say so |

Everything else keeps its normal weight. `deployment-auth-secret`, `deployment-site-url` and `convex-config` fail in every environment.

### What it reads and probes

The command also reads some of production's values, and opens your site as a visitor would. A setting you chose on purpose, such as `sandbox` for a demo, only warns.

| Finding | Fails when | Warns when |
|---|---|---|
| `deployment-email-from` | `EMAIL_FROM` is missing, so email reaches only test addresses | The deployment is a `sandbox` |
| `site-url-origin` | `SITE_URL` is local, not HTTPS, or not an address | It can't be read |
| `email-sender-domain` | Your domain isn't verified, or belongs to another Resend account | The key may only send, so the domain can't be read |
| `email-reputation` | In the last 7 days, more than 4% of emails bounced or more than 0.08% were marked as spam, on 100 sends or more | Either is past half its limit |
| `email-quota` | | Your email plan has a daily limit |
| `billing-catalog-production` | Something in your catalog has no live id | The same on a `sandbox` |
| `site-https` | The site redirects to plain HTTP | There is no HSTS header, which keeps browsers on HTTPS, or the site redirects to another address |
| `site-csp` | The security headers block the backend | There are none |
| `site-backend-url` | The site talks to another deployment, such as development's | The page doesn't say which |
| `site-gated-page` | A stranger gets a private page from a cache | The page answers, instead of sending them to sign in |
| `monitoring-health` | The health check shows its details to anyone | It is missing, or reports a problem |

### The list

Where the command checks an item, its finding is named. The rest is yours.

::steps{level="4"}

#### Auth

- [ ] `AUTH_SECRET` is production's own, with 32 random bytes or more.
- [ ] `SITE_URL` is your app's public address. Sign-in trusts only this one.
- [ ] The [first administrator](/docs/build/auth/admin#make-the-first-administrator) exists (`admin-bootstrap`).
- [ ] A [bot check](/docs/build/auth/sign-in/bots) is on (`bot-protection`).
- [ ] The [launch phase](/docs/build/growth/launch) is the one you mean: early access, invite only or public.

#### Email

- [ ] `EMAIL_FROM` is an address on a verified subdomain of yours ([Deliverability](/docs/build/email/delivery#get-email-into-inboxes)).
- [ ] Your plan at Resend covers launch day.
- [ ] Marketing email has a sender of its own, and your postal address ([Follow email law](/docs/ship/compliance/email-law)).
- [ ] You sent a code to a real mailbox, and it arrived.

#### Billing

- [ ] The provider has approved your account, so it can pay you ([Before you can be paid](/docs/build/billing/providers#before-you-can-be-paid)).
- [ ] The catalog is at the provider's live account, and the new `billing.generated.ts` is committed and deployed ([Go live](/docs/build/billing/setup#go-live)).
- [ ] You bought something with a real card, and refunded it.
- [ ] Your refund policy and terms are online.
- [ ] If you sell to consumers in the EU, the [withdrawal button](/docs/ship/compliance/subscriptions#show-the-withdrawal-button) is on, and `notify` names who hears about [a refund to send](/docs/ship/compliance/subscriptions#when-a-refund-is-yours-to-send).
- [ ] If you sell subscriptions to consumers in Germany, [the cancel page](/docs/ship/compliance/subscriptions#show-the-cancel-page) is on, and every page links it.
- [ ] The [consent box](/docs/ship/compliance/subscriptions#credit-packs) for credit packs is on, and says what fits what you sell: credits or digital content.

#### Webhooks

- [ ] Both answer (`billing-webhook-route`, `email-webhook-route`).
- [ ] If you moved one with `routes` in `defineBackend`, the provider knows the new address.
- [ ] You know how to [change a secret](/docs/ship/security/secrets) without losing an event.

#### AI

- [ ] The gateway has a spending limit of its own ([Go to production](/docs/build/ai/models/gateway#go-to-production)), and your app has a [daily one](/docs/build/ai/models#cap-the-daily-spend).
- [ ] If people can post or generate images, they are [checked](/docs/build/ai/content-safety), and someone reads the reports.
- [ ] What a model made is [labelled](/docs/ship/compliance/ai-transparency).

#### Privacy

- [ ] Your [privacy notice](/docs/ship/compliance/privacy) names every service you use, and the [legal bases](/docs/ship/compliance/privacy#name-your-legal-bases) are yours.
- [ ] You decided on a [minimum age](/docs/build/auth/accounts/consents#what-the-law-asks-about-age), and set it if your app needs one.
- [ ] Your terms and privacy policy have a version, and sign-up [records who accepted it](/docs/build/auth/accounts/consents).
- [ ] You deleted a test account, and opened the "keep my account" link in the email ([Account data](/docs/build/auth/accounts/data)).

#### Monitoring

- [ ] Errors arrive in [Sentry](/docs/operate/monitoring#set-up-sentry), from the browser, your server and the backend (`deployment-monitoring-dsn`, `monitoring-app`).
- [ ] An uptime service calls `/api/backend/health` ([The health endpoint](/docs/operate/monitoring#the-health-endpoint)).
- [ ] Convex's [usage warnings](/docs/operate/monitoring#convex-usage) reach someone who reads them (`monitoring-usage-alerts`).
- [ ] You know who may [pause](/docs/operate/flags#kill-switches) sign-ups, checkout or AI.
- [ ] An encrypted [backup](/docs/operate/runbooks#back-up-every-week) is made every week, its private key is in your password manager, and you [restored one](/docs/operate/runbooks#try-a-restore) once.

#### The app

- [ ] A private page sends a stranger to sign in, and no cache rule covers it ([Caches](/docs/build/ui#caches)).
- [ ] Your [accessibility statement](/docs/ship/compliance/accessibility#publish-an-accessibility-statement) is true: it names the parts that fall short, and the footer links it.
- [ ] Search engines stay out of private pages: `curl -sI https://app.example.com/account | grep -i x-robots-tag` ([Search engines](/docs/build/ui#search-engines)).
- [ ] If the backend has its own domain, both [addresses](/docs/ship/deploy#put-your-own-domain-in-front) are set.
- [ ] New versions of your dependencies [wait a day](/docs/ship/security/supply-chain) before you install them.

::

### Launch from a waitlist

You can open to the people on your waitlist first, without a deploy:

1. **Let people in by groups** from the [waitlist](/docs/build/growth/launch/waitlist), so that sign-ups and emails come at a pace you can follow.
2. **Invite others** with [codes and links](/docs/build/growth/launch/invites).
3. **Tell those who asked to hear from you** with an [announcement](/docs/build/growth/engage/announcements).
4. **Open to everyone:** switch the phase to public in the admin console.

Before a big group, check the hourly limits for the whole app: 200 codes for new accounts (`signUpOtpGlobal`), 300 for everyone else (`emailOtpGlobal`), and 200 invitations (`invitationGlobal`). [Raise them](/docs/ship/security/rate-limits) if you expect more.

If something goes wrong, the `pause_signups` switch stops new accounts. People who already have one still sign in.

### After launch

Run `npx nuxt-backend doctor --prod` again after every change of a value. [Monitor production](/docs/operate) says where to look each day, and [Respond to incidents](/docs/operate/runbooks) what to do when something breaks.

## Deploy

::card-group
  :::card{icon="i-pixelarticons-cloud-upload" title="Deploy to production" to="/docs/ship/deploy"}
  The command, the build command for your host, which values live where, and your own domain.
  :::

  :::card{icon="i-simple-icons-vercel" title="Deploy to Vercel" to="/docs/ship/deploy/vercel"}
  Start from the template or your own project, and turn on what Vercel adds.
  :::

  :::card{icon="i-pixelarticons-git-branch" title="Previews and staging" to="/docs/ship/deploy/previews"}
  A backend of its own for every branch, and a demo on the test modes.
  :::

::

## Security

::card-group
  :::card{icon="i-pixelarticons-shield" title="Security" to="/docs/ship/security"}
  What the package protects, what is yours, and how to report a problem.
  :::

  :::card{icon="i-pixelarticons-shield" title="Guarantees" to="/docs/ship/security/guarantees"}
  Rules that always hold, each with the test that proves it.
  :::

  :::card{icon="i-pixelarticons-contact" title="Who can do what" to="/docs/ship/security/access"}
  Sign-in, sessions, roles, and everything an outsider can reach.
  :::

  :::card{icon="i-pixelarticons-speed-fast" title="Rate limits" to="/docs/ship/security/rate-limits"}
  The limits you have, and how to change one or add your own.
  :::

  :::card{icon="i-pixelarticons-cloud-download" title="Webhooks" to="/docs/ship/security/webhooks"}
  How an event is checked, and the log of what arrived.
  :::

  :::card{icon="i-pixelarticons-repeat" title="Secrets" to="/docs/ship/security/secrets"}
  Where each one is kept, and how to change it without an outage.
  :::
::

## Compliance

::card-group
  :::card{icon="i-pixelarticons-university" title="Compliance" to="/docs/ship/compliance"}
  Which laws reach your app, and who answers for what.
  :::

  :::card{icon="i-pixelarticons-hidden" title="Privacy" to="/docs/ship/compliance/privacy"}
  The legal pages, cookies, and what is stored about a person.
  :::

  :::card{icon="i-pixelarticons-flag" title="Moderation" to="/docs/ship/compliance/moderation"}
  Reports, reasons and appeals, when people can post.
  :::

  :::card{icon="i-pixelarticons-receipt" title="Subscriptions" to="/docs/ship/compliance/subscriptions"}
  Withdrawal, renewals and cancelling.
  :::
::

## What you get

Generated from the code. Each name links to its reference.

::what-you-get{area="ship"}
::

## Related

- [Diagnostics](/docs/reference/cli/diagnostics): every finding, and its fix.
- [Monitor production](/docs/operate): where to look once people use your app.
