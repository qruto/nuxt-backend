/**
 * Reference › CLI: each command's contract line (COMMAND_CONTRACTS, which
 * every command declares beside itself in src/cli/), and Diagnostics: one
 * entry per `doctor` finding (src/diagnostics/findings/), under its app capability, at the
 * anchor `/d/<id>` lands on, with the report's JSON Schema. The finding ids also go into the docs
 * route table, which turns each into a short link.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { main } from '../../src/cli/main.ts'
import { COMMAND_CONTRACTS, describeSideEffects, loadCommandTree } from '../../src/cli/contract.ts'
import { FINDINGS } from '../../src/diagnostics/findings/index.ts'
import { CAPABILITY_NAMES } from '../../src/convex/core/capabilities/index.ts'
import { PROPER_NOUNS } from '../docs-style.mjs'
import { blocks, code, table } from './markdown.mjs'
import { root } from './source.mjs'

// --- Command contracts -------------------------------------------------------

/** The CLI with every subcommand loaded, so each one has registered its contract. */
export const CLI = await loadCommandTree(main)

/** Every command of the CLI by its path (`env push`), however deep. */
export function commandPaths(command = CLI, path = []) {
  const subCommands = command.subCommands ?? {}
  if (Object.keys(subCommands).length === 0) return [path.join(' ')]
  return Object.entries(subCommands).flatMap(([name, sub]) => commandPaths(sub, [...path, name]))
}

/** Text that starts a clause after a code span: its first letter lowered, unless its first word is a name (`Convex`). */
export function clause(text) {
  const trimmed = text.replace(/\.$/, '')
  return PROPER_NOUNS.some(noun => trimmed.startsWith(noun)) ? trimmed : trimmed.replace(/^([A-Z])(?=[a-z])/, first => first.toLowerCase())
}

/** A command's contract on one line: what it may change, what the envelope's `data` holds, and what an exit code says here beyond the CLI's table. */
export function contractLine(path) {
  const contract = COMMAND_CONTRACTS.get(path)
  if (!contract) throw new Error(`\`${path}\` declares no contract (withContract in src/cli/)`)
  const exits = Object.entries(contract.exitCodes ?? {}).map(([exit, meaning]) => `${code(exit)} ${clause(meaning)}`).join('; ')
  return [
    `**Side effects:** ${describeSideEffects(contract)}.`,
    ...contract.data ? [`**\`--json\`:** \`data\` is ${clause(contract.data)}.`] : [],
    ...exits ? [`**Exit codes:** ${exits}.`] : [],
  ].join(' ')
}

/** The region name of a command's contract line: `env push` → `cli-env-push`. */
export const contractRegion = path => `cli-${path.replace(/ /g, '-')}`

// --- Diagnostics -------------------------------------------------------------

/**
 * What each finding checks, when it fails rather than warns, and how to fix
 * it. A finding added to the registry needs its entry here: the lookup
 * throws without one. `fails` is when it fails in any mode; `prodFails`,
 * when it fails under `--prod` only; `prodOnly` marks a finding only
 * `doctor --prod` reports; `prelaunch`, one that stays a warning under
 * `--prod` while billing is not launched (`billing-launch`); `notChecked`, one
 * that only says what doctor cannot read, and how to set it up.
 */
export const FINDING_DOCS = {
  'backend-site-url': {
    checks: 'A backend site URL is configured: the site origin derived from `NUXT_PUBLIC_BACKEND_URL` (or the `url` module option, or `CONVEX_DEPLOYMENT`), or `NUXT_PUBLIC_BACKEND_SITE_URL` for a custom domain; and that 0.6\'s `NUXT_PUBLIC_CONVEX_SITE_URL` is not set without it, since nothing reads that name any more.',
    why: 'Without it the `/api/auth` proxy has no target, so nobody can sign in.',
    fix: 'Normally derived for you; set `NUXT_PUBLIC_BACKEND_URL` to point at another deployment, or `NUXT_PUBLIC_BACKEND_SITE_URL` for a custom domain or a self-hosted backend. Rename `NUXT_PUBLIC_CONVEX_SITE_URL` to it, with the same value.',
  },
  'deployment-env': {
    checks: 'The deployment env could be read at all (`npx convex env list`).',
    why: 'Every `deployment-*` check reads it; without it they cannot run.',
    fix: 'Run `npx convex dev` once to provision a deployment, then run `doctor` again.',
  },
  'deployment-backend-environment': {
    checks: '`BACKEND_ENVIRONMENT` is set on the deployment: the kind of deployment, which decides email\'s test mode, the billing sandbox, the local origins auth trusts, the sign-in codes in the logs and the environment reports name. Under `--prod` its value is read (`convex env get`, compared and never printed): `production` passes; unset, `development` and `preview` fail; `sandbox`, a demo or staging app on purpose, warns, and so does a value that is none of the four.',
    prodFails: 'it is not set, or says `development` or `preview`',
    why: 'Without it every provider stays in its test mode: mail reaches only the email provider\'s test addresses, checkout takes test cards, and nobody pays. A `development` value on production also trusts local origins and logs sign-in codes.',
    fix: 'Run `npx nuxt-backend env push` (`--prod` for production): it derives the value from the deployment\'s kind, and `doctor --fix` does the same. A demo or staging app sets `sandbox` by hand (`npx convex env set --prod BACKEND_ENVIRONMENT sandbox`).',
  },
  'deployment-removed-env': {
    checks: 'None of the variables that 0.2.0 removed is still set on the deployment: `EMAIL_TEST_MODE`, `BILLING_ENVIRONMENT`, `MONITORING_ENVIRONMENT`, `AUTH_TRUST_LOCAL_ORIGINS`, `NUXT_BACKEND_LOG_OTP`, `BILLING_SIMULATOR_URL` and `NUXT_BACKEND_SIMULATE_MODELS`. It warns and names each one it finds.',
    why: 'Nothing reads them any more, and they still say something the deployment no longer does: `BACKEND_ENVIRONMENT` decides the modes they once set.',
    fix: 'Remove each one: `npx convex env remove NAME` (`--prod` for production).',
  },
  'env-defaults': {
    checks: 'The project\'s preview env defaults hold `AUTH_SECRET` and `SITE_URL`, so a new preview deployment\'s first push goes through. Not checked with `--prod`, or when the defaults cannot be read.',
    why: 'A preview deployment starts with nothing but those defaults, and the push fails without the required pair.',
    fix: 'Run `npx nuxt-backend env push --defaults preview --site-url <url>`, or fill the preview\'s env in its build ([Preview deployments](/docs/reference/cli#preview-deployments)).',
  },
  'auth-secret': {
    checks: '`AUTH_SECRET` is set on the deployment, or visible locally, at least 32 characters and not a placeholder.',
    fails: 'it is too short or a placeholder',
    why: 'It signs sessions and encrypts the keys the session tokens are signed with; a weak one makes them guessable.',
    fix: 'Generate one (`openssl rand -base64 32`) and push it: `npx nuxt-backend env push`, or `doctor --fix` on a dev deployment.',
  },
  'site-url': {
    checks: '`SITE_URL` is a valid http(s) URL.',
    fails: 'it is malformed',
    why: 'Auth trusts it as the app origin, and invitation and gift emails link to it.',
    fix: 'Set `SITE_URL` to the app\'s origin, such as `https://app.example.com`.',
  },
  'deployment-auth-secret': {
    checks: '`AUTH_SECRET` is set on the deployment.',
    fails: 'it is not set',
    why: 'A deploy fails without it.',
    fix: '`npx nuxt-backend env push` provisions it on a dev deployment; set it yourself everywhere else.',
  },
  'deployment-site-url': {
    checks: '`SITE_URL` is set on the deployment.',
    fails: 'it is not set',
    why: 'A deploy fails without it.',
    fix: '`npx nuxt-backend env push` defaults it on a dev deployment; pass `--site-url` everywhere else.',
  },
  'page-paths': {
    checks: 'The paths the deployment serves on and links to (`paths` from the deployed `backend:authConfig`: the auth route, and the invitation, keep-account, security, waitlist, login, unsubscribe, report, settings and privacy pages) against the ones `nuxt.config` declares (`backend.pages`, `auth` included). They differ when the deployed code predates the generated `config.generated.ts`, or does not pass its `config` to `defineBackend` (`backend.ts`) and `defineAuthConfig` (`auth.config.ts`). No finding when the deployment or `nuxt.config` cannot be read.',
    fails: 'any path differs',
    why: 'A different auth route sends the proxy to routes the deployment does not serve, so nobody signs in; a different page path sends the email that links to it to a 404.',
    fix: 'Pass the generated `paths` on as the scaffold does, then let `npx convex dev` push, or deploy.',
  },
  'email-transport': {
    checks: '`EMAIL_API_KEY` is visible locally or set on the deployment.',
    why: 'Without it, email sends no-op and sign-in codes to real addresses are refused.',
    fix: 'Add the provider key to `.env.local` and push it (`npx nuxt-backend env push`, or `doctor --fix`).',
  },
  'email-webhook-secret': {
    checks: '`EMAIL_WEBHOOK_SECRET` is visible locally or set on the deployment.',
    why: 'Without it, delivery events are refused and `useEmailStatus` stays at `sent`.',
    fix: '`npx nuxt-backend email sync` creates or finds the webhook, and stores its secret on the deployment.',
  },
  'deployment-email-api-key': {
    checks: '`EMAIL_API_KEY` is set on the deployment.',
    why: 'Without it, email sends no-op and sign-in codes to real addresses are refused.',
    fix: 'Push it from `.env.local`: `npx nuxt-backend env push`, or `doctor --fix`.',
  },
  'deployment-email-from': {
    checks: '`EMAIL_FROM` is set on the deployment. Under `--prod`, unset fails, unless production is a deliberate sandbox (`BACKEND_ENVIRONMENT=sandbox`), where it warns.',
    prodFails: 'it is not set and the deployment is not a deliberate sandbox',
    why: 'Without it, the provider\'s onboarding sender is used, which delivers only to its test addresses and the account owner: sign-in codes, invitations and gifts to anyone else are refused.',
    fix: 'Set a sender on your verified domain, such as `Acme <hello@acme.com>`, and push it (`npx convex env set --prod EMAIL_FROM` on production).',
  },
  'deployment-email-webhook-secret': {
    checks: '`EMAIL_WEBHOOK_SECRET` is set on the deployment.',
    why: 'Without it, delivery events are refused and `useEmailStatus` stays at `sent`.',
    fix: 'Run `npx nuxt-backend email sync`, which stores the webhook\'s secret there, or `doctor --fix`.',
  },
  'email-webhook-route': {
    checks: 'An unsigned empty POST to `/email/events` on the site URL: `404` is not mounted and fails; `503` is mounted but fail-closed, its secret unset, and warns; any other 4xx is mounted and passes; any other status warns as unexpected, and an unreachable site warns.',
    fails: 'the route answers `404`',
    why: 'The provider delivers events there; unmounted, every delivery is lost.',
    fix: 'Keep the managed `backend/http.ts`, which mounts it, and set `EMAIL_WEBHOOK_SECRET`.',
  },
  'billing-access': {
    prelaunch: true,
    checks: '`BILLING_ACCESS_TOKEN` is visible locally or set on the deployment.',
    why: 'Without it, billing queries return empty and checkout fails when called.',
    fix: 'Add an organization access token to `.env.local` and push it.',
  },
  'billing-webhook-secret': {
    prelaunch: true,
    checks: '`BILLING_WEBHOOK_SECRET` is visible locally or set on the deployment.',
    why: 'Without it, billing events are refused and entitlements refresh only on demand.',
    fix: '`npx nuxt-backend billing sync` creates the endpoint and stores its secret on the deployment.',
  },
  'deployment-billing-access-token': {
    prelaunch: true,
    checks: '`BILLING_ACCESS_TOKEN` is set on the deployment.',
    why: 'Without it, billing queries return empty and checkout fails when called.',
    fix: 'Push it from `.env.local`: `npx nuxt-backend env push`, or `doctor --fix`.',
  },
  'deployment-billing-webhook-secret': {
    prelaunch: true,
    checks: '`BILLING_WEBHOOK_SECRET` is set on the deployment.',
    why: 'Without it, billing events are refused and entitlements refresh only on demand.',
    fix: 'Run `npx nuxt-backend billing sync`, which stores the endpoint\'s secret there.',
  },
  'billing-webhook-route': {
    prelaunch: true,
    checks: 'An unsigned empty POST to `/billing/events` on the site URL: `404` is not mounted and fails; `503` is mounted but fail-closed, its secret unset, and warns; any other 4xx is mounted and passes; any other status warns as unexpected, and an unreachable site warns.',
    fails: 'the route answers `404`',
    why: 'The provider delivers events there; unmounted, entitlements never refresh on their own.',
    fix: 'Keep the managed `backend/http.ts`, which mounts it once `backend.ts` sets `billing`, and run `billing sync`.',
  },
  'billing-webhook-enabled': {
    checks: 'Whether the billing provider still delivers to the deployment\'s `/billing/events` endpoint, read with the token visible here. Polar turns an endpoint off after 10 failed deliveries in a row. No finding without a token, or before `billing sync` made the endpoint.',
    why: 'An endpoint that is off receives nothing: subscriptions, orders and refunds never reach the deployment, and entitlements go stale.',
    fix: 'Fix what made the deliveries fail (`billing-webhook-route` says whether the route answers), then run `npx nuxt-backend doctor --fix`: once the route answers the probe, it turns the endpoint back on after you confirm, and you can [replay](/docs/ship/security/webhooks#replay-a-delivery) what Polar held back.',
  },
  'billing-webhook-events': {
    checks: 'Whether the deployment\'s billing endpoint is subscribed to every event the package handles (checkouts, customers, members, orders, subscriptions, refunds, products and benefits).',
    why: 'An event the endpoint is not subscribed to never reaches the deployment: a refund or a cancellation it misses leaves the app\'s copy wrong.',
    fix: 'Run `npx nuxt-backend doctor --fix`: it subscribes the endpoint to the missing events after you confirm.',
  },
  'billing-meter-usage': {
    checks: 'Every meter in `billing.catalog.ts` is funded by a plan or pack credit grant, or billed by a usage price.',
    why: 'An orphan meter records spends nobody pays for.',
    fix: 'Grant the meter\'s credits from a plan or a pack, bill it with a usage price, or drop it.',
  },
  'billing-meter-mirror': {
    checks: 'Whether the provider\'s meter has every spend the credit ledger recorded over an hour ago, read with one query of the component\'s usage records, and on Polar, with `BILLING_ACCESS_TOKEN` in the env doctor reads (the process env alone under `--prod`), whether each meter\'s ingested usage totals what the ledger sent it: the units of a meter that sums a property, the number of spends of one that counts events. Polar counts in whole UTC days, so the totals cover those after the day of the ledger\'s first spend there, up to the end of yesterday and a year at most; before one has passed, there is nothing to compare. The credit ledger grants and keeps the balance, so no balance is compared; each spend is also sent to the provider\'s meter (`usage.ingest`), retried every ten minutes until it takes it. Where no spend goes to a provider meter (Stripe, Dodo and Creem keep none) it says it does not apply. No finding when the deployment cannot be read, and no totals when the provider cannot be read or the deployment holds more than 400,000 sent spends.',
    why: 'Balances stay right, but the provider\'s usage reports and any usage-based price lag behind the ledger until the mirror catches up, and count the provider\'s total where it took usage the ledger never sent.',
    fix: 'A lag: read the `billing.meter_mirror_failed` lines in the deployment\'s logs (`npx convex logs`) for the provider\'s answer: a revoked token or a deleted meter stops the mirror until it is fixed, then it catches up on its own. Other totals: look for events your own code ingests under the meter\'s event name, which the meter counts too. An erased account\'s spends stay at the provider and leave the ledger, so a small surplus there is expected.',
  },
  'billing-effects': {
    checks: 'Whether the backend component\'s `billingEffects` table holds a `failed` row: what a billing delivery owed the rest of the app (the activity trail, an email, a gift, a referral, your `billing:event` hook) that failed all five tries. On dev it lists each kind with its `errorCode` and how many; under `--prod`, only how many. It never names an account, an order or a subscription. No finding when the deployment cannot be read.',
    why: 'The delivery itself, its records and its credits are kept, but somebody never got that email or gift, or your hook never heard of the change, until it runs again.',
    fix: 'Read the `billing.effect_failed` warnings in the deployment\'s logs (`npx convex logs`) for the error of each try, and fix its cause first. Then run `npx nuxt-backend doctor --fix` (with `--prod` for production): once you confirm, it puts them all back, and each goes on at the step that failed, so nothing it already did is done twice. The emails, gifts and hooks they still owe go out then. Of one more than two hours old, what time has overtaken is left out: an abandoned checkout\'s email, the soft opt-in\'s topics, and the notifications and emails about a failed payment, a cancellation, a start or an end of a plan that is no longer so. The activity trail still gets its entry, dated when the change was. Your hook hears of every change, so compare `event.subscription` or `event.order`, which are read as they are now. One that fails again is tried five times more, then listed again.',
  },
  'billing-unreadable': {
    checks: 'Whether the backend component\'s delivery log holds a billing delivery of the last 30 days that could not be read: its event named an order, a subscription or a refund the provider\'s adapter could not make sense of, nor read back by id. It says how many, when the last one came, and names up to 10 of the objects by the provider\'s own ids. It never names an account. No finding when the deployment cannot be read.',
    why: 'The provider was answered as if all was well, so it does not send the event again: a paid order, a refund or a plan change may be missing from your records until it does.',
    fix: 'Send each one again from the webhook log in the provider\'s dashboard: the first try did not count, so it is handled in full, and once it is read it leaves this list. A subscription can be read again instead with `npx nuxt-backend billing resync` (with `--prod --yes` for production); an order or a refund cannot. One that stays unreadable after that is a bug worth reporting, with the event\'s type.',
  },
  'billing-sweep-handle': {
    checks: 'Whether the backend component still holds the gift or referral sweep\'s handle after `backend.ts` dropped the `billing` or `referrals` key, read with one query of the component\'s tables. No finding when the deployment cannot be read or the options cannot be read from the source.',
    why: 'The component wakes the handle\'s function every hour it has work, and that function now refuses with `unavailable`: the sweep fails every hour, and the gifts or rewards it would deliver wait.',
    fix: 'Put the key back in `defineBackend`, or, to drop the domain for good, delete the table\'s one row in the backend component\'s data (`npx convex dashboard`). Nothing removes it for you.',
  },
  'billing-organization': {
    checks: '`BILLING_ACCESS_TOKEN` is visible locally and the provider answers with it for the billing environment `BACKEND_ENVIRONMENT` names (the provider\'s sandbox unless it is `production`). It also warns when the deployment holds `BILLING_ACCESS_TOKEN` and the env doctor reads here does not (the process env alone under `--prod`): the provider checks were skipped then, and it says how to run them. It warns too when the provider the token is for is not settled, since doctor sends it to none: `BILLING_PROVIDER` is a name the package does not know, it is not set beside the token and the deployment cannot be read, or only `.env.local` names one for a production token.',
    why: 'The cross-checks of the provider\'s settings below need it; they are skipped without it.',
    fix: 'Create a token for the environment you sync (an expired one, or one from the other environment, is refused). For a token kept on the deployment only, run doctor with it in the env: `BILLING_ACCESS_TOKEN=<the deployment\'s token> npx nuxt-backend doctor --only billing`. For a provider that is not settled, set `BILLING_PROVIDER` beside the token.',
  },
  'billing-customer-mapping': {
    checks: 'The billing provider knows the customers the deployment maps billing entities onto: the first ten Polar customers the backend links, asked for one by one with the `BILLING_ACCESS_TOKEN` doctor reaches the provider with (the process env alone under `--prod`). No finding without a token, or when the deployment or the provider cannot be read.',
    why: 'The backend links an entity to its customer once. After `BILLING_ACCESS_TOKEN` moves to another organization (a new sandbox, say), every mapped customer is one the provider does not know, and the provider refuses each such entity\'s portal and plan changes.',
    fix: 'On a dev deployment, run `npx nuxt-backend billing reset`: it syncs the catalog to the token\'s organization, clears the deployment\'s billing data and puts every billing entity back on the free plan. Or point `BILLING_ACCESS_TOKEN` back at the organization the data came from, which is the fix on production.',
  },
  'billing-multiple-subscriptions': {
    checks: 'The provider allows one active subscription per customer when the catalog has several plans, or a free plan beside a paid one.',
    why: 'With several allowed, a customer can hold two plans at once and the plan-change flow cannot tell which to change. Every billing entity holds the free plan, so with one in the catalog a checkout outside the package leaves a customer on two.',
    fix: 'Turn off multiple subscriptions in the provider\'s organization settings, or set `multipleSubscriptions` on purpose.',
  },
  'billing-proration': {
    checks: 'How the provider settles a plan change (its proration setting).',
    why: 'It decides what a customer pays the moment they switch plans.',
    fix: 'Pick the proration behaviour you mean in the provider\'s organization settings.',
  },
  'billing-feature-grace': {
    checks: 'The grace period the provider keeps a plan\'s features for after its subscription ends (Polar\'s benefit revocation grace period), when the catalog has features.',
    why: 'With a grace period, the provider\'s customer portal keeps listing a plan\'s features after its subscription ends.',
    fix: 'Set the grace period to zero, or keep it on purpose.',
  },
  'billing-trial-abuse': {
    checks: 'Trial abuse prevention is on when a plan has a trial.',
    why: 'Without it, one customer can start the same trial again and again.',
    fix: 'Run `npx nuxt-backend doctor --fix`: it turns trial abuse prevention on at the provider after you confirm, or turn it on in the provider\'s organization settings.',
  },
  'billing-customer-emails': {
    checks: 'The provider\'s own customer emails for a confirmed order, a subscription, a renewal, a failed payment and a cancelled or ended subscription, and its renewal and trial reminders, are on.',
    why: 'Billing, gift and referral events reach people in the app only, and the app never sends a copy of the provider\'s emails. With these off, a renewal charge or a failed payment would reach no inbox at all while the person is away, and a yearly renewal or a trial\'s end would come without a reminder.',
    fix: 'Run `npx nuxt-backend doctor --fix`: it turns the emails back on at the provider after you confirm (never off), or turn them on in its dashboard, under Settings, Customer notifications.',
  },
  'billing-portal': {
    checks: 'The customer portal offers plan changes when the catalog has several plans.',
    why: 'Without it, `<BillingPortalLink>` opens a portal where the customer cannot switch plans.',
    fix: 'Turn on plan changes in the provider\'s customer portal settings.',
  },
  'billing-checkout-links': {
    checks: 'No checkout link made in the provider\'s dashboard sells a product of the catalog (an archived product sells nothing). The package never makes one. No finding when the token may not read the organization\'s checkout links.',
    why: 'A purchase through such a link names no billing entity: the provider makes a customer of the buyer\'s email, which the app maps to nobody, so the buyer pays and the app grants nothing, or a second plan lands beside the free one.',
    fix: 'Delete those links in the provider\'s dashboard, and link to the app\'s pricing page instead: its checkout names the billing entity.',
  },
  'billing-currency': {
    checks: 'Every plan and pack the catalog sells has a price in the organization\'s default presentment currency, whatever currency the catalog pins. The free plan and a plan\'s pass are left out: the sync prices them at nothing in it itself.',
    why: 'The provider makes no product without a price in that currency, so `billing sync` refuses the catalog before it creates anything, and a plan or pack added later is never made.',
    fix: 'Add the currency to those prices in `billing.catalog.ts` (`prices: { usd: …, eur: … }`) and run `npx nuxt-backend billing sync`, or make the catalog\'s currency the organization\'s default in the provider\'s dashboard.',
  },
  'billing-plan-features': {
    checks: 'Every plan product that exists carries the plan\'s features. Credits are no benefit: the credit ledger grants them. A product not made yet is left to the sync.',
    why: 'The sync finds a product by its key and keeps what it was made with: a feature added to the catalog since, or one another app\'s catalog on the same organization left off, reaches none of its subscribers until it is attached.',
    fix: 'Run `npx nuxt-backend billing sync`: it attaches a missing feature to the plan\'s product, and the provider grants it to its current subscribers too.',
  },
  'billing-catalog-drift': {
    checks: 'On Polar (on Stripe, Dodo and Creem the products are yours, mapped by id, and doctor reads no price there), every plan and pack product that exists is priced as the catalog prices it, in each currency both name. A retired plan is not checked, and a product not made yet is left to the sync.',
    why: 'The sync adds a currency the catalog adds to a product and keeps its trial in line, but never changes an amount it made, since an order references its price: a price changed since, in the catalog or in the provider\'s dashboard, means customers pay what the provider has, while the pricing page shows the catalog\'s.',
    fix: 'Put `billing.catalog.ts` back to what the provider sells, or rename the key to publish a new product at the catalog\'s price ([Sync](/docs/build/billing/catalog#sync): drift is reported, never fixed). `npx nuxt-backend billing sync --dry-run` lists the same drift.',
  },
  'billing-credit-features': {
    checks: 'On Polar, no product of this app\'s catalog still carries a `meter_credit` benefit the package attached (`managedBy` in its metadata) before the credit ledger granted credits. A benefit of your own is never counted.',
    why: 'The credit ledger grants a plan\'s and a pack\'s credits, and the app spends the ledger\'s balance. A package credit benefit left on a product has the provider grant the same credits a second time on its meter, a balance nothing in the app reads.',
    fix: 'Run `npx nuxt-backend billing sync`: it detaches the package\'s credit benefits from the products this app sells, each listed (`--dry-run` lists them first and changes nothing), and never a benefit of your own.',
  },
  'billing-catalog-missing': {
    checks: 'Billing is set up (`BILLING_ACCESS_TOKEN` here or on the deployment, or `BILLING_PROVIDER`), and `backend/billing.catalog.ts` declares no catalog.',
    why: 'The catalog in code is what every provider sells from: without one the deployment runs, but nothing is for sale and the pricing page is empty.',
    fix: 'Declare the plans and packs in `backend/billing.catalog.ts` ([Catalog](/docs/build/billing/catalog)), then run `npx nuxt-backend billing sync`.',
  },
  'billing-gift-products': {
    checks: 'On Polar, every plan offered as a gift (`gift: { months }`) has a private one-time gift product per length, with none of the plan\'s benefits.',
    why: 'A purchaser buys a plan\'s gift as its gift product for the length; the pass it buys is the backend\'s own record, so no other product is needed. A missing one refuses that gift, a public one shows the plan where nobody should buy it, and one with benefits grants its purchaser what was meant for someone else.',
    fix: 'Run `npx nuxt-backend billing sync`: it creates the missing products. Make a public one private, and detach a benefit, in the provider\'s dashboard.',
  },
  'billing-feature-flags': {
    checks: 'Every catalog feature is the provider\'s native feature flag.',
    why: 'The customer portal lists one of another type as a note, not as a feature. `useFeatures().has(key)` works either way: it reads the catalog.',
    fix: 'Delete it in the provider\'s dashboard, then run `npx nuxt-backend billing sync`, which makes it a feature flag.',
  },
  'billing-promotion-limits': {
    checks: 'Every catalog discount with a `code` (a public promotion) has a `perCustomer` limit, a `maxRedemptions` cap and an `endsAt`. No finding when the catalog has no discounts.',
    why: 'Coupon sites list codes: a public one is redeemed by whoever finds it, as often as nothing stops them, for as long as it runs.',
    fix: 'Add the missing limits to the discount in `billing.catalog.ts`, then run `npx nuxt-backend billing sync`.',
  },
  'billing-promotion-portal': {
    checks: 'No `forever` discount is limited to some plans while the customer portal changes plans. No finding when the catalog has no discounts, or when the provider can\'t be read.',
    why: 'The provider keeps a subscription\'s discount across any plan change, so a customer who switches plans in the portal takes a discount meant for one plan onto another.',
    fix: 'Turn off plan changes in the provider\'s customer portal settings and switch plans through your own checkout, or give the discount a `once` or `{ months }` duration.',
  },
  'agent-files': {
    checks: '`AGENTS.md` holds the `nuxt-backend` section the app\'s installed version writes (or the version-free one the templates ship), with its markers paired, `.mcp.json` has the `nuxt-backend` server (the developer MCP server), and every skill copy in `.agents/skills/` (and every copy of its own in `.claude/skills/`) is one the installed version ships, as it ships it: line endings and dotfiles aside. A project with no `AGENTS.md`, or with none or only some of the skills, passes with a note.',
    why: 'The section points coding agents at the skills in `node_modules`, which match the installed version, and agents read the copies in `.agents/skills/` on their own; a stale copy, or one of a skill the version no longer ships, sends them to names another version had.',
    fix: 'Run `npx nuxt-backend init --agents`: it rewrites only the section, adds the developer MCP server, and replaces the stale skill copies. It removes a copy only of a skill the package has retired; delete or rename any other `nuxt-backend-*` skill the finding names yourself. A skill the project\'s `skills-lock.json` lists belongs to the skills CLI, which `init` leaves it to: `npx skills add ./node_modules/nuxt-backend/skills --skill \'*\' -y` reinstalls the installed version\'s. When the markers don\'t pair up, keep one start and one end marker around the section, or delete every marker, first.',
  },
  'env-example': {
    checks: 'The app\'s `.env.example` lists every name the package\'s own lists (the file `init` writes) for each capability the app uses, set or commented out (`# NAME=`), and lists no name that neither the package nor the app\'s code reads: one that is not the package\'s, not the platform\'s, Nuxt\'s or the host\'s by its prefix (`CONVEX_`, `NUXT_`, `NITRO_`, `VERCEL_`, `SENTRY_`, …), and that no source or config file of the app names, its `.github` workflows included. A capability counts as used when the file lists one of its names or the env here (`.env`, `.env.local`, the shell) sets one; the backend\'s own names always count, so an app that dropped billing is not asked for the billing names. It warns, naming each one. No `.env.example`, no finding; one it cannot read (a folder of that name, a file you may not read) warns, and the other checks still run.',
    why: 'The file is how a person or an agent setting the app up learns what to set. It drifts as the package moves on: a release reads a name the app\'s copy never got, so nobody sets it, and a name nothing reads any more still asks for a value.',
    fix: 'Add each missing name as `# NAME=` under its group, as the package\'s own file lists it ([Environment variables](/docs/reference/configuration/environment-variables)), and remove each name nothing reads. A name a tool outside the app\'s code reads can stay; the warning names it.',
  },
  'name-collisions': {
    checks: 'The app\'s own components (`app/components/`, named as Nuxt names them) and composables (the top level of `app/composables/` and `app/utils/`), against the names the installed package and the Convex module under it register. It always passes: the message names each shared name and the file it is in.',
    passes: true,
    why: 'A same-named component is how an app swaps a [part](/docs/reference/components/parts), so sharing a name is often meant. One shared by accident hides the package\'s from that app.',
    fix: 'Nothing, when you meant it. Otherwise rename yours.',
  },
  'bundle-duplicates': {
    checks: 'The last `npx nuxt-backend analyze` run, kept in `node_modules/.cache/nuxt-backend/analyze.json`: a package the Convex bundle holds more than once (the analyzer\'s `duplicate-package` insight) warns, and names each package with what removing the extra copies would save. A package that every component bundles again is not one, since Convex bundles each component on its own. `doctor` never runs the analyzer: there is no finding until a run exists, nor once a lockfile is newer than the run, since the install it measured has changed.',
    why: 'Each copy is code the deployment pushes and loads: two versions of one package, installed under different dependencies, are bundled twice.',
    fix: 'Dedupe the install (`pnpm dedupe`), or align the version your code asks for with the one a dependency uses, then run `npx nuxt-backend analyze --only convex` again: it names each copy and what imports it ([See what is inside your bundles](/docs/test/doctor#see-what-is-inside-your-bundles)).',
  },
  'ai-stream-route': {
    checks: 'An unsigned empty POST to `/ai/stream` on the site URL: `404` is not mounted and fails; any 4xx is mounted and passes; any other status warns as unexpected, and an unreachable site warns. Checked once `backend/backend.ts` sets `ai`.',
    fails: 'the route answers `404`',
    why: '`useAiStream` starts its streams there.',
    fix: 'Keep the managed `backend/http.ts`, which mounts it once `backend.ts` sets `ai`.',
  },
  'ai-components': {
    checks: 'Whether the components `ai.chat` and `ai.knowledge` run on are mounted: a backend file that declares a chat needs `app.use(agent)` of `@convex-dev/agent/convex.config`, and one that declares a knowledge store `app.use(rag)` of `@convex-dev/rag/convex.config`, in `convex.config.ts`. Read from the source.',
    why: 'The app mounts the Agent and RAG components itself; without the mount, every chat message and every knowledge call is refused (`unavailable`).',
    fix: '`pnpm add @convex-dev/agent` (or `@convex-dev/rag`), then import its `convex.config` and `app.use` it in `backend/convex.config.ts`.',
  },
  'ai-spend-limit': {
    checks: 'On a production whose `BACKEND_ENVIRONMENT` is `sandbox`, a public demo, whether `defineBackend({ ai })` sets a `spendLimit`. Read from the source; no finding off a sandbox, or for a backend without the `ai` key. It runs under `--prod` only.',
    prodOnly: true,
    why: 'Anyone may sign up to a demo, and its model calls are real: a sandbox refuses every metered call, stream, job and chat reply (`not_ready`, reason `no_budget`) until a daily ceiling caps what they cost.',
    fix: 'Set `defineBackend({ ai: { spendLimit: { usdPerDay } } })` in `backend/backend.ts` ([Cap the daily spend](/docs/build/ai/models#cap-the-daily-spend)).',
  },
  'ai-gateway-budget': {
    checks: 'Off a sandbox, what caps production\'s model spend in dollars. The gateways its calls go through come from the order of `defineBackend({ ai: { gateway, routes } })`: in each, the first that answers on production (the Convex AI Gateway with `@convex-dev/ai-sdk-provider` installed on Convex Cloud, the Vercel AI Gateway with `AI_GATEWAY_API_KEY`), and the Vercel one alone for calls pinned to a region, once production holds its key. A `spendLimit` under the `ai` key, read from the source, passes. Each gateway\'s own cap is not checked, as doctor reads no Convex team or Vercel account: the finding names it and how to set it. No finding on a sandbox ([`ai-spend-limit`](#ai-spend-limit)), for a backend without the `ai` key, or when no model call goes anywhere ([`deployment-ai-gateway-api-key`](#deployment-ai-gateway-api-key) says why).',
    prodOnly: true,
    why: 'Credits cap what each workspace spends in your prices; a cap in dollars is the last line, whatever the prices say. The Convex usage limit\'s `warning` ([`monitoring-usage-alerts`](#monitoring-usage-alerts)) only emails, and its `disable` pauses the whole deployment.',
    fix: 'Set `defineBackend({ ai: { spendLimit: { usdPerDay } } })` in `backend/backend.ts`, which pauses AI alone ([Cap the daily spend](/docs/build/ai/models#cap-the-daily-spend)), and cap each gateway: the Convex team\'s spending limit on its billing page, a Vercel AI Gateway budget with `vercel ai-gateway budgets set` ([Cap what the gateway spends](/docs/build/ai/models/gateway#cap-what-the-gateway-spends)).',
  },
  'ai-moderation-images': {
    checks: 'Whether the image checks a backend file asks for (`images` in an `ai.moderate` or `ai.requireSafe` call, or in a `moderate` option) can run. The default classifier for images, Llama Guard 4, answers through either gateway, but has no host in a pinned region (`defineBackend({ ai: { inferenceRegion } })`): there the default is `openai/gpt-oss-safeguard-20b`, which reads text only. A classifier named in `moderation.model`, or an image provider in `moderation.contentSafety`, passes as the app\'s own choice.',
    why: 'A check with images that its classifier cannot read is refused as unchecked (`unavailable`, reason `not_configured`) rather than passed: every upload checked that way is refused.',
    fix: 'Name an [image provider](/docs/build/ai/content-safety/providers) in `defineBackend({ ai: { moderation: { contentSafety } } })`, or a classifier that reads images and that a host in the region serves, in `defineBackend({ ai: { moderation: { model } } })`. See [Content safety](/docs/build/ai/content-safety).',
  },
  'ai-moderation-providers': {
    checks: 'The moderation providers a backend file names in `defineBackend({ ai: { moderation } })` (`azure`, `openai`, `arachnid-shield`, or one of the app\'s own): a backend that checks images has a known-abuse match; and, where `defineBackend({ ai: { inferenceRegion: \'eu\' } })` pins processing to the EU, `azureContentSafety({ region })` names an EU region. With no provider named, nothing needs one.',
    why: 'Without a known-abuse match, an upload of known child sexual abuse material reaches the other providers. A resource outside the EU processes images there.',
    fix: 'Add `knownAbuse: { provider: \'arachnid-shield\' }`. Create the Content Safety resource in an EU region and name it. See [Choose moderation providers](/docs/build/ai/content-safety/providers).',
  },
  'deployment-content-safety-endpoint': {
    checks: '`CONTENT_SAFETY_ENDPOINT` is set on the deployment, once a backend file names `azure` for `contentSafety` in `defineBackend({ ai: { moderation } })`. With no provider that reads it, nothing needs it.',
    why: 'The provider that reads it refuses every check it is asked for (`unavailable`, reason `not_configured`), and the content it would check is refused as unchecked.',
    fix: 'Add `CONTENT_SAFETY_ENDPOINT` to `.env.local` and run `npx nuxt-backend env push` (`--prod` for production). See [Choose moderation providers](/docs/build/ai/content-safety/providers).',
  },
  'deployment-content-safety-key': {
    checks: '`CONTENT_SAFETY_KEY` is set on the deployment, once a backend file names `azure` for `contentSafety` in `defineBackend({ ai: { moderation } })`. With no provider that reads it, nothing needs it.',
    why: 'The provider that reads it refuses every check it is asked for (`unavailable`, reason `not_configured`), and the content it would check is refused as unchecked.',
    fix: 'Add `CONTENT_SAFETY_KEY` to `.env.local` and run `npx nuxt-backend env push` (`--prod` for production). See [Choose moderation providers](/docs/build/ai/content-safety/providers).',
  },
  'deployment-second-opinion-key': {
    checks: '`SECOND_OPINION_KEY` is set on the deployment, once a backend file names `openai` for `secondOpinion` in `defineBackend({ ai: { moderation } })`. With no provider that reads it, nothing needs it.',
    why: 'The provider that reads it refuses every check it is asked for (`unavailable`, reason `not_configured`), and the content it would check is refused as unchecked.',
    fix: 'Add `SECOND_OPINION_KEY` to `.env.local` and run `npx nuxt-backend env push` (`--prod` for production). See [Choose moderation providers](/docs/build/ai/content-safety/providers).',
  },
  'deployment-known-abuse-key': {
    checks: '`KNOWN_ABUSE_KEY` is set on the deployment, once a backend file names `arachnid-shield` for `knownAbuse` in `defineBackend({ ai: { moderation } })`. With no provider that reads it, nothing needs it.',
    why: 'The provider that reads it refuses every check it is asked for (`unavailable`, reason `not_configured`), and the content it would check is refused as unchecked.',
    fix: 'Add `KNOWN_ABUSE_KEY` to `.env.local` and run `npx nuxt-backend env push` (`--prod` for production). See [Choose moderation providers](/docs/build/ai/content-safety/providers).',
  },
  'deployment-ai-gateway-api-key': {
    checks: 'A route for every `provider/model` id a backend file names (in a `model` option or a `ctx.model()` call, as a string), through the order `defineBackend({ ai: { gateway } })` names as a literal (the default order when it names none). With no model named, nothing needs one. In the default order, on Convex Cloud with `@convex-dev/ai-sdk-provider` installed, the Convex AI Gateway answers on a paid plan, so `AI_GATEWAY_API_KEY` is optional there. `gateway: \'vercel\'` needs the key everywhere; `gateway: \'convex\'` never reads it, and warns without the provider package, on an anonymous local deployment, and on a self-hosted one; a local deployment linked to a project passes, on that team\'s plan. An order it cannot read as a literal (a variable, the shorthand `{ gateway }`, an empty list, spread options, two `defineBackend` calls that differ) warns that the route is not checked. An id built at run time is not read.',
    why: 'Without a gateway in the order that can serve the deployment, every call to a named model is refused. Convex runs actions on its own servers, never on Vercel, so the Vercel AI Gateway\'s keyless sign-in never reaches them: it needs the key.',
    fix: 'For the Vercel AI Gateway, create a key in its dashboard, add it to `.env.local`, then push it: `npx nuxt-backend env push`, or `doctor --fix`. Production takes a key of its own, with its own budget: `npx convex env set --prod AI_GATEWAY_API_KEY` (`env push --prod` never sends `.env.local`\'s). For the Convex AI Gateway, install `@convex-dev/ai-sdk-provider` and use Convex Cloud on a paid plan. See [Choose a gateway](/docs/build/ai/models/gateway#choose-a-gateway).',
  },
  'deployment-provenance-private-key': {
    checks: '`PROVENANCE_PRIVATE_KEY` is set on the deployment, once a backend file turns provenance on (`defineBackend({ ai: { provenance } })` with anything but `false`, or a `ctx.storeImage` call). With provenance off, nothing needs it.',
    why: 'It signs the C2PA manifest `ctx.storeImage` writes into every generated image. Without it, images carry the IPTC source type only, with no signed manifest (`ai.provenance_unsigned`), which the EU AI Act\'s machine-readable marking expects from production.',
    fix: 'Run `npx nuxt-backend env push` (`--prod` for production), or `doctor --fix`: when `.env.local` has no key, it generates one with its certificate, keeps both there and sets them on the deployment. See [Label AI-generated content](/docs/build/ai/provenance#the-signing-key).',
  },
  'deployment-provenance-certificate': {
    checks: '`PROVENANCE_CERTIFICATE` is set on the deployment, once a backend file turns provenance on, as for `deployment-provenance-private-key`.',
    why: 'Each manifest carries the certificate chain its signature is checked with: without it, nothing is signed.',
    fix: 'Run `npx nuxt-backend env push` (`--prod` for production): it generates the key and the certificate together. For a named signer, put a certificate from a CA on the C2PA trust list and its key in the two variables. See [Label AI-generated content](/docs/build/ai/provenance#the-signing-key).',
  },
  'bot-protection': {
    checks: 'Whether the deployment checks for bots: it takes proofs (`PROTECTION_PROOF_SECRET`), challenge answers (`PROTECTION_CHALLENGE_SECRET_KEY`), or both. On a local deployment it passes as test mode, on a cloud dev deployment as development; under `--prod` it warns when neither is set, when production\'s env names cannot be read, or when production takes proofs only and nothing links the project to Vercel (no `.vercel/project.json`, no `VERCEL` in the env), where alone they are signed.',
    why: 'Without a bot check, a script can request sign-in codes and create accounts as fast as the rate limits allow, each code an email in your sending reputation. Off Vercel no proof is signed, so a deployment that takes proofs only refuses everyone.',
    fix: 'On Vercel, set production\'s own `PROTECTION_PROOF_SECRET` in the app\'s env and on the deployment (`npx convex env set --prod PROTECTION_PROOF_SECRET`), and link the project (`vercel link`) so doctor sees it. Elsewhere, set `NUXT_PUBLIC_BACKEND_CHALLENGE_SITE_KEY` for the app and `PROTECTION_CHALLENGE_SECRET_KEY` on the deployment. See [Turn on bot protection](/docs/build/auth/sign-in/bots).',
  },
  'protection-proof': {
    checks: 'The proof secret both sides hold: present on each, at least 32 characters, and the same value. With the secret here and on the deployment, doctor signs a proof for an empty sign-in code request with it, for the site URL it probes, and sends that: the deployment refuses it (`forbidden`, `bot_check`) when the secrets differ or that site URL is not its own `CONVEX_SITE_URL`, and answers that the address is missing when they match. Any other answer is a warning: nothing checked the proof. The request sends nothing and spends no limit, and the value never leaves this machine. Under `--prod` only the process env speaks for the app (`vercel env pull`), never `.env.local`, and it warns when production\'s secret shares a key with `.env.local`\'s.',
    fails: 'the deployment refuses the proof signed here, or, outside production, it takes proofs while the dev server has no secret to sign them with and no challenge stands in',
    why: 'The deployment refuses every protected request without a proof that passes: two different secrets refuse everyone, and a secret only on the app\'s side leaves the deployment\'s own URL open to anyone who skips the app. A proof names its deployment, so development\'s never passes on production; production holds its own secret all the same, so a leaked `.env.local` leaks nothing of it.',
    fix: 'In development, one value in `.env.local` and on the dev deployment: `npx nuxt-backend env push --force PROTECTION_PROOF_SECRET`. On production, its own value, generated with `openssl rand -base64 32` and set on the deployment (`npx convex env set --prod PROTECTION_PROOF_SECRET`) and in the app host\'s production env, never pushed from `.env.local`.',
  },
  'protection-challenge-keys': {
    checks: 'The challenge\'s two keys: the site key the app shows (`NUXT_PUBLIC_BACKEND_CHALLENGE_SITE_KEY`) and the secret key the deployment verifies with (`PROTECTION_CHALLENGE_SECRET_KEY`), both or neither. A site key alone warns; the secret key alone refuses every code request without a proof. Under `--prod` it reads the app\'s keys from the shell\'s env only (`vercel env pull`): the provider\'s test keys found there fail, and a deployment that verifies answers while no site key is visible warns, since doctor cannot check it.',
    fails: 'the deployment asks for answers the app never gives (and no proof stands in)',
    prodFails: 'production runs on the provider\'s test keys',
    why: 'A widget nothing verifies protects nothing; a deployment that wants an answer the app never sends refuses everyone; the test keys answer the same for every caller.',
    fix: 'Create a widget in the provider\'s dashboard, set its site key for the app and its secret key on the deployment (`npx nuxt-backend env push`), or remove both.',
  },
  'waitlist-bot-check': {
    checks: 'Whether a waitlist\'s join is checked for bots. An app with a waitlist (`defineBackend({ access: { waitlist } })`) passes the join through `verifyHuman`, which lets everyone in while the deployment holds neither `PROTECTION_PROOF_SECRET` nor `PROTECTION_CHALLENGE_SECRET_KEY`. It runs under `--prod` only; development answers human and says so.',
    prodOnly: true,
    why: 'Each join asks for a sign-in code, so an unchecked form is a way to send mail to any address and to fill the list with addresses nobody owns.',
    fix: 'On Vercel, set production\'s own `PROTECTION_PROOF_SECRET` in the app\'s env and on the deployment; elsewhere set the challenge\'s site key for the app and its secret key on the deployment ([Block bots](/docs/build/auth/sign-in/bots)).',
  },
  'contact-bot-check': {
    checks: 'Whether the contact form can be used. An app that turns the form on (`defineBackend({ email: { contact } })`) passes each message through `verifyHuman`, and on production the form is refused while the deployment holds neither `PROTECTION_PROOF_SECRET` nor `PROTECTION_CHALLENGE_SECRET_KEY`. It runs under `--prod` only; development answers human and says so.',
    prodOnly: true,
    why: 'A public form nothing checks is a way to fill your team\'s inbox, so production refuses it until the bot check is set up.',
    fix: 'On Vercel, set production\'s own `PROTECTION_PROOF_SECRET` in the app\'s env and on the deployment; elsewhere set the challenge\'s site key for the app and its secret key on the deployment ([Block bots](/docs/build/auth/sign-in/bots)).',
  },
  'protection-guest-jobs': {
    checks: 'Whether a job queue open to signed-out visitors (`guest` on `backend.ai.defineQueue` or a kind) has `PROTECTION_PROOF_SECRET` on the deployment. No finding when no visitor may start a job.',
    why: 'A guest job needs a proof that names its visitor, signed with `PROTECTION_PROOF_SECRET` like the visitor cookie: without it, every guest job is refused.',
    fix: 'Add `PROTECTION_PROOF_SECRET` to `.env.local` and run `npx nuxt-backend env push`; the Nuxt server needs the same value. Production takes a secret of its own, set by hand on the deployment and on the app\'s host ([Let guests generate](/docs/build/ai/jobs/priority#guests)).',
  },
  'deployment-protection-proof-secret': {
    checks: '`PROTECTION_PROOF_SECRET` is set on the deployment. Unset passes: the deployment then takes no proof. It warns when `.env.local` holds one the deployment lacks.',
    why: 'The deployment checks a proof only with the secret the app\'s server signs it with.',
    fix: 'Add it to `.env.local` and run `npx nuxt-backend env push` (`--prod` for production), or `doctor --fix`.',
  },
  'deployment-protection-challenge-secret-key': {
    checks: '`PROTECTION_CHALLENGE_SECRET_KEY` is set on the deployment. Unset passes: the deployment then takes no challenge answer. It warns when `.env.local` holds one the deployment lacks.',
    why: 'The deployment verifies a challenge answer with the provider under this key.',
    fix: 'Add it to `.env.local` and run `npx nuxt-backend env push` (`--prod` for production), or `doctor --fix`.',
  },
  'consent-urls': {
    checks: 'Whether each required consent that `defineBackend({ account: { consents } })` declares in `backend/backend.ts` has a `url`. It reads the declaration from the source, so a `consents` that is not an object literal in the call is left alone. It runs under `--prod` only.',
    prodOnly: true,
    why: 'The agreement line on the sign-up form and the prompt that asks again after a change link each kind to its `url`: a required kind without one points nowhere, and a person cannot read what they agree to.',
    fix: 'Add the page of the document as the kind\'s `url`, such as `/terms` ([Record consents](/docs/build/auth/accounts/consents#declare-your-consents)).',
  },
  'site-url-origin': {
    checks: 'Production\'s `SITE_URL`, its origin read off the deployment (`convex env get --prod SITE_URL`; the app\'s public origin, no secret, so the findings print it): an `https` origin passes; one on this machine (`localhost`, a `.localhost` name, a loopback address), a plain `http` one or no URL at all fails. An `https` origin of its own is the site the live probes below check; nothing is probed over plain HTTP, so this finding alone reports it. No finding when `SITE_URL` is not set (`deployment-site-url` fails).',
    prodFails: 'it is a local origin, plain HTTP, or not a URL',
    prodOnly: true,
    why: 'Auth trusts it as the one browser origin, and every emailed link starts with it: left at the dev default, links point at the developer\'s machine; over plain HTTP, browsers keep passkeys and secure cookies away.',
    fix: 'Set the app\'s public origin on production: `npx convex env set --prod SITE_URL https://app.example.com`.',
  },
  'site-gated-page': {
    checks: 'An anonymous request to a page behind the sign-in gate (`backend.pages.settings`, `/settings` by default) on production\'s site: a redirect to the sign-in page (`backend.pages.login`) passes; a `200` that carries a cache\'s mark (`x-vercel-cache` `HIT`, `STALE` or `PRERENDER`, `cf-cache-status: HIT`, `x-nitro-prerender`, an `age`) fails; any other `200`, a redirect elsewhere, a `404` or no answer warns.',
    prodFails: 'the page is served to an anonymous visitor from a cache',
    prodOnly: true,
    why: 'A private page rendered once and cached is served to everyone, with the data of whoever it was rendered for; one rendered only in the browser sends its shell before the gate runs.',
    fix: 'Drop the `swr`, `isr`, `cache` or `prerender` route rule that reaches the page (the module exempts private pages at their exact paths only), and keep server rendering on for it.',
  },
  'site-auth-proxy': {
    checks: 'An anonymous `GET <pages.auth>/ok` (`/api/auth/ok` by default) on production\'s site, Better Auth\'s own health answer through the sign-in proxy: `{ ok: true }` passes; a `5xx` fails; a `404`, another answer or none warns.',
    prodFails: 'the proxy answers `5xx`: it cannot reach the deployment',
    prodOnly: true,
    why: 'The proxy forwards to the HTTP routes\' origin the build baked in, derived from the backend URL the build knew. A build that knew none (`NUXT_PUBLIC_BACKEND_URL` set for the runtime only) leaves it empty, and every sign-in request fails.',
    fix: 'Set `NUXT_PUBLIC_BACKEND_URL` where the app builds, or set `NUXT_PUBLIC_BACKEND_SITE_URL` on the app\'s host to the deployment\'s `https://<name>.convex.site` URL, then redeploy ([Deploy to Vercel](/docs/ship/deploy/vercel#keys-and-environment)).',
  },
  'account-deletions': {
    checks: 'The accounts people asked to delete that are still there more than a day past their date: one or more warns. They are counted on the deployment (`convex run --component backend --inline-query`, which answers the count and reads out no account). A deletion put off because the account is the only owner of a workspace others belong to has a new date, and is not counted. No finding when the deployment cannot be read.',
    why: 'The call that erases an account was scheduled when the deletion was asked for, under the function name of that release. 0.7 moved every function, so a deletion 0.6 scheduled never runs unless `upgrade` scheduled it again: the account and its data stay, though its owner was told they would go.',
    fix: '`npx nuxt-backend doctor --fix`, confirmed first, or `npx nuxt-backend upgrade` (`--prod --yes` for production): both schedule them again, and an account past its date is erased at once, for good. A cancelled deletion stays cancelled.',
  },
  'admin-bootstrap': {
    checks: 'Whether an account on the deployment holds the `admin` role, read off the auth tables of the `backend` component (`convex run --component backend --inline-query`, which answers `true` or `false` and reads no address). An account whose roles include `admin` passes (`admin,support` too); none warns. Only the `admin` role itself is looked for: administrators who hold only a role of the app\'s own read as none, so give them `admin` as well. No finding when the deployment cannot be read, or when it holds more than 8,000 accounts and none of the first 8,000 is an administrator.',
    why: 'Until an account holds the role, nobody can open the admin console at `/admin`, ban an account, sign its devices out or act as it to help.',
    fix: 'Sign in once with your address, then run `npx nuxt-backend doctor --fix` at a terminal and enter it: the package\'s `setUserRole` makes that account an administrator and records the change on the activity trail. Without a terminal: `npx convex run backend:setUserRole \'{"email":"you@example.com","role":"admin"}\'` ([Run the admin console](/docs/build/auth/admin)).',
  },
  'deployment-email-dev-inbox': {
    checks: '`EMAIL_DEV_INBOX`, the dev inbox\'s page reader, once it is set (unset, `getSandboxInbox` answers nothing and there is usually no finding). Set outside production passes. Set on a deployment whose `BACKEND_ENVIRONMENT` is `production` warns, and under `--prod` so does a production that is not a deliberate `sandbox`. Under `--prod`, a deliberate `sandbox` whose `backend/backend.ts` re-exports `nuxt-backend/api`, `getSandboxInbox` with it, warns while it is unset: the demo publishes an inbox that answers nothing.',
    why: 'The reader is opt-in and never answers on production: left set there, the variable says the inbox is published when it is not.',
    fix: 'On production, remove it: `npx convex env remove --prod EMAIL_DEV_INBOX`. `npx nuxt-backend dev` sets it on dev deployments and `npx nuxt-backend deploy --sandbox` on a sandbox; set it by hand on a preview that publishes the inbox: administrators use a passkey there ([Become the administrator of a preview](/docs/ship/deploy/previews#become-the-administrator-of-a-preview)).',
  },
  'email-sender-domain': {
    checks: 'What production reports of its own email (`posture:email`, run with production\'s admin key; the deployment asks the email provider with its own `EMAIL_API_KEY`, and only derived facts come back): the domain of `EMAIL_FROM` is verified in the provider account that key belongs to, with sending on. Verified passes; partly verified, or verified with a record the provider no longer finds (`temporary_failure`), warns; not verified, not in the account, sending off, or an `EMAIL_FROM` that holds no address fails. A key the provider refuses (deleted, inactive, suspended) fails too; a key that may only send, a provider that does not answer, and a deployment that does not report (a release before `posture:email`, or a Convex CLI that cannot reach production or times out) warn. No finding without `EMAIL_FROM` or `EMAIL_API_KEY`: their `deployment-*` findings report those.',
    prodFails: 'the domain is not verified, not in the key\'s account, or not sending; the key is refused; or `EMAIL_FROM` holds no address',
    prodOnly: true,
    why: 'The provider refuses mail from a domain its account has not verified, so every sign-in code would be refused on the day of launch.',
    fix: 'Add the domain in the email provider\'s dashboard, publish the DNS records it lists and wait for it to verify, or set `EMAIL_FROM` to an address on a verified domain ([Get email into inboxes](/docs/build/email/delivery#get-email-into-inboxes)). For a refused key, create one and set it: `npx convex env set --prod EMAIL_API_KEY`.',
  },
  'email-reputation': {
    checks: 'The last 7 days of production\'s sending, as the email provider counts them (read with a full-access key): the bounce rate (bounced over sent) against the provider\'s limit of 4%, and the complaint rate (marked as spam over delivered) against 0.08%. Under half of each passes, and so does a week with nothing sent; from half the limit it warns; above it, it fails once 100 or more were sent, and warns on fewer, where one bounce moves the rate too far.',
    prodFails: 'a rate is above the provider\'s limit, on 100 sends or more',
    prodOnly: true,
    why: 'Above either limit, the provider may pause the account\'s sending until the rate falls, and sign-in codes stop with everything else.',
    fix: 'Find the cause in the email provider\'s dashboard: addresses that no longer exist, or sign-ups by bots ([Turn on bot protection](/docs/build/auth/sign-in/bots)), then send less until the rates fall.',
  },
  'email-key-permission': {
    checks: 'The reach of the deployment\'s `EMAIL_API_KEY`, as its own email sync reads it (a dry run of `backend:syncEmail`): a full-access key passes, a key that may only send warns. No finding without a key.',
    why: 'Topics, contacts, segments and the webhook need a full-access key: with a sending key, nobody\'s choices reach the provider and `email sync` can create nothing.',
    fix: 'Create a full-access key at the email provider, put it in .env.local and run `npx nuxt-backend env push --force`.',
  },
  'email-topics': {
    checks: 'Whether every topic `defineBackend({ email: { topics } })` declares exists at the email provider, with the same name, description and default subscription. Only when topics are declared.',
    why: 'A topic missing at the provider has no id on the deployment: a person\'s choice stays on the deployment and never reaches the provider\'s contact, so a broadcast to the topic misses them.',
    fix: 'Run `npx nuxt-backend email sync`, or `doctor --fix`. A topic whose default differs was made by the provider with the other default, which it cannot change: rename the topic to make a new one.',
  },
  'email-flows': {
    checks: 'Whether every lifecycle flow `defineBackend({ email: { lifecycle } })` turns on runs on the deployment as the code declares it, and has its template and its automation at the email provider. Only when flows are declared.',
    why: 'A flow `email sync` has not caught up with starts nothing: the deployment runs the flows from the settings the last sync kept, and an email whose automation is missing at the provider is never sent.',
    fix: 'Run `npx nuxt-backend email sync`, or `doctor --fix`. A template the provider has already is left as it is, so an edit made in its editor stays.',
  },
  'email-webhook-events': {
    checks: 'Whether the email provider has a webhook at the deployment\'s `/email/events` that sends every event the package reads: delivery status, `email.clicked`, `contact.topics.updated` and `suppression.*`.',
    why: 'Without `contact.topics.updated`, a choice made on the provider\'s own page never reaches the deployment, and a send under a topic would still go to a person who left it. Without `email.clicked`, the sunset rule sees no clicks.',
    fix: 'Run `npx nuxt-backend email sync`, or `doctor --fix`: it adds the events, or creates the webhook and stores its secret as `EMAIL_WEBHOOK_SECRET`.',
  },
  'email-webhook-enabled': {
    checks: 'Whether the email provider still delivers to the deployment\'s webhook, read by the deployment\'s own email sync as a dry run. Resend turns off a webhook whose deliveries keep failing.',
    why: 'A webhook that is off receives nothing: bounces, complaints and topic changes never reach the deployment, so a send may go to an address that bounced or a person who left the topic.',
    fix: 'Fix what made the deliveries fail (`email-webhook-route` says whether the route answers), then run `npx nuxt-backend doctor --fix`: once the route answers the probe, it turns the webhook back on after you confirm, and you can [replay](/docs/ship/security/webhooks#replay-a-delivery) what was held back.',
  },
  'email-region': {
    checks: '`EMAIL_REGION` against the region the email provider sends the sending domain\'s mail from (`EMAIL_FROM`\'s domain), read by the deployment\'s own `email sync` dry run. A mismatch warns, naming the region to set; unset with a known region passes and says so. No finding while the domain\'s region is unknown.',
    why: 'The provider sets the region per domain. `EMAIL_REGION` records it for the privacy pages and the data map, so a stale value names the wrong place your mail goes through.',
    fix: 'Set `EMAIL_REGION` to the region the finding names in `.env.local` and run `npx nuxt-backend env push` (`--prod` for production).',
  },
  'email-postal-address': {
    checks: 'Under `--prod`, whether the brand has a postal address when topics are declared: `backend.brand.address` in `app.config`, or `defineBackend({ brand: { address } })`.',
    prodOnly: true,
    why: 'CAN-SPAM asks every commercial email for the sender\'s valid postal address, and every email under a topic carries it in its footer.',
    fix: 'Set `backend.brand.address` in `app.config` (or `brand.address` of `defineBackend`) to a real, current postal address.',
  },
  'email-marketing-from': {
    checks: 'Under `--prod`, whether `EMAIL_MARKETING_FROM` is set when topics are declared.',
    prodOnly: true,
    why: 'Without it, marketing mail goes from `EMAIL_FROM`: a spam complaint about a newsletter then counts against the address that sends sign-in codes.',
    fix: 'Set `EMAIL_MARKETING_FROM` to an address on a subdomain of its own, and run `npx nuxt-backend env push --prod --yes`.',
  },
  'email-quota': {
    checks: 'The sending quota production\'s account has used, as the email provider\'s response headers report it: a daily quota (the free plan\'s) warns, with what it has used today and this month; a monthly quota alone passes. No finding when no header carries it.',
    prodOnly: true,
    why: 'Once a daily quota is reached, every send stops until midnight UTC, sign-in codes included: a launch day\'s sign-ups can reach it by noon.',
    fix: 'Move the account to a paid plan before launch: it has a monthly quota only.',
  },
  'billing-adapter-ids': {
    checks: 'Every price of a paid plan still sold (`pro`, `pro:year`) and every pack has its id in `billing.generated.ts` under the environment billed (`sandbox`, or `production` under `--prod`) and the provider `BILLING_PROVIDER` names, with that provider\'s shape: a Polar product (a UUID), a Stripe price (`price_…`), a Dodo product (`pdt_…`), a Creem product (`prod_…`). On Stripe, Dodo or Creem the checks that read Polar\'s organization, its webhook endpoint and its customers do not run, and a gap warns in development; on Polar only the shape is checked here, and the organization\'s checks say the rest.',
    fails: 'an id has another shape than the provider\'s',
    prelaunch: true,
    why: 'A catalog key with no id is not for sale, and a Stripe product id (`prod_…`) where its price id belongs fails every checkout of it.',
    fix: 'Run `npx nuxt-backend billing sync` against the provider (with `--prod` for production): it creates or updates each product and writes its id to `billing.generated.ts` ([Stripe, Dodo and Creem](/docs/build/billing/providers)).',
  },
  'billing-adapter-token': {
    checks: 'On Stripe or Creem, `BILLING_ACCESS_TOKEN` visible here is a key of the environment billed: a test key for the sandbox, a live one for production; on Stripe, a secret or restricted key (`sk_…`, `rk_…`). No finding when it fits, without a token, or on Dodo, whose keys do not say. Under `--prod` it reads the shell\'s key, for the environment production bills in; production\'s own is not read.',
    fails: 'the key is another environment\'s, or not a Stripe key',
    why: 'A deployment refuses to bill with a key of the other mode: a live key in development would charge real cards, and a test key in production would sell to a test card.',
    fix: 'Put the test-mode key in `.env.local` and run `npx nuxt-backend env push --force BILLING_ACCESS_TOKEN`. Set the live one with `npx convex env set --prod BILLING_ACCESS_TOKEN`.',
  },
  'billing-adapter-promotions': {
    checks: 'The catalog declares promotions (`discounts`) still running that the provider can\'t apply: on Dodo and Creem, which take none from the catalog, or on Stripe before `billing sync` made them. A checkout that names one is refused, and the pricing page offers none. No finding without one.',
    why: 'A promotion the app advertises would be refused at checkout.',
    fix: 'On Stripe, run `npx nuxt-backend billing sync`. On Dodo and Creem, create the codes in the provider\'s dashboard: a checkout takes one as `discountCode`.',
  },
  'billing-adapter-usage': {
    checks: 'On Stripe, Dodo or Creem, a plan still sold prices usage past its credits (`usage`). Only Polar bills that. No finding without one.',
    why: 'Nothing bills the overage there: a spend with `allowOverage` takes the balance below zero, and nobody pays for it. The package\'s own AI work does the same with a charge for work already done, whatever your spends ask: the charge an AI job owes (one given up too, when an admin retries it), and a stream or chat reply that settles after its reservation was released on timeout. Each goes past the balance by at most its own price, and several add up, unbilled.',
    fix: 'Sell more credits as packs, and spend without `allowOverage`, so a spend of your own past the balance is refused (`insufficient_credits`); AI work already done still settles past it, so keep each job\'s and reply\'s price small against what a plan grants. Or bill on Polar, which bills that overage too.',
  },
  'billing-catalog-production': {
    checks: 'Every price of a plan still sold (`pro`, `pro:year`), every pack and every meter of `billing.catalog.ts` has its production id in `billing.generated.ts`, which `billing sync --prod` writes. A retired plan is not asked for. A gap fails once production bills in the production environment and its billing is launched, and warns while it bills in the sandbox, on purpose or by default, or before billing launches there ([`billing-launch`](#billing-launch)). No finding without a catalog, or when the id map does not load.',
    prodFails: 'production bills in the production environment, its billing is launched, and an id is missing',
    prodOnly: true,
    why: 'The backend looks a product up by its catalog key in the production ids: one without its id cannot be checked out, and a meter without its id records no spend.',
    fix: 'Run `npx nuxt-backend billing sync --prod --yes`, and commit the `billing.generated.ts` it writes.',
  },
  'billing-launch': {
    checks: 'Whether billing sells on production yet, by the rule the deployment follows: a production that bills in the provider\'s production environment (`BACKEND_ENVIRONMENT=production`) is launched once it holds `BILLING_ACCESS_TOKEN` and `billing.generated.ts` has production products. Not launched warns, naming which is missing and the steps that launch it; until then [`billing-access`](#billing-access), [`deployment-billing-access-token`](#deployment-billing-access-token), [`billing-webhook-secret`](#billing-webhook-secret), [`deployment-billing-webhook-secret`](#deployment-billing-webhook-secret), a fail-closed [`billing-webhook-route`](#billing-webhook-route) and [`billing-catalog-production`](#billing-catalog-production) warn rather than fail, and `doctor --prod` reads billing as missing, not failing. No finding while production bills in the sandbox, where billing is always launched, or for an app with no billing catalog.',
    prodOnly: true,
    why: 'A production deployment can open before its billing does, while the provider reviews the organization: its pricing reads "Plans open soon" and every sale is refused (`unavailable`, reason `not_launched`), by design rather than by a broken setup ([Before billing launches](/docs/build/billing/setup#before-billing-launches)).',
    fix: 'Launch it as [Go live](/docs/build/billing/setup#go-live) says: set the live token on production, run `npx nuxt-backend billing sync --prod --yes` with production\'s deploy key, commit and deploy the `billing.generated.ts` it writes, then start everyone who joined meanwhile on the free plan with `npx convex run --prod backend:startFreePlan \'{}\'`.',
  },
  'site-https': {
    checks: 'An anonymous request to the root of production\'s site, at the `https` origin its `SITE_URL` names, following its redirects: answered at that origin, with `Strict-Transport-Security` for a day or more. A redirect to plain HTTP fails; a redirect to another origin, no HSTS, a shorter one or a `5xx` warns. A site that was not probed at all is one warning, on the first probe the run checks (this one, else `site-gated-page`, `mcp-challenge` or `monitoring-health`), and no other probe runs: a site that does not answer, or, in a run without the auth capability, whose `site-url-origin` would say so, a `SITE_URL` that names no `https` origin of its own.',
    prodFails: 'the root redirects to plain HTTP',
    prodOnly: true,
    why: 'Without HTTPS, sessions and sign-in codes cross the network in the clear; without HSTS, a browser may try plain HTTP first; on another origin, the browser holds sessions and passkeys for an origin auth does not trust.',
    fix: 'Serve the app over HTTPS at the origin `SITE_URL` names, and keep the security headers on (nuxt-security, which the module registers, sends HSTS for 180 days).',
  },
  'site-csp': {
    checks: 'The root\'s `Content-Security-Policy`: in every policy it holds (a header sent twice, by the app and by the host or a proxy, is two, and browsers enforce each), `connect-src` (else `default-src`) lets the browser reach the deployment the page talks to and its WebSocket twin (`https://<slug>.convex.cloud` and `wss://<slug>.convex.cloud`), as browsers match sources: an exact origin, a `*.` host, a scheme, `*`. A gap fails; a WebSocket let through only by its `https` origin\'s source warns (current browsers connect, some older engines do not); no policy at all warns. A page that names no deployment URL (a custom domain for the deployment) leaves the policy unjudged, and `site-backend-url` warns.',
    prodFails: 'the policy blocks the deployment or its WebSocket',
    prodOnly: true,
    why: 'A policy that blocks the deployment blocks every query, mutation and realtime update in the browser; with no policy, an injected script may send data anywhere.',
    fix: 'The module adds the deployment the page talks to (its runtime config) to `connect-src` of the security headers\' `/**` rule, so a gap comes from elsewhere: a policy the app host or a proxy adds, a route rule more specific than `/**` that sets its own `connect-src`, or the module\'s policy turned off (`contentSecurityPolicy: false`) with one set elsewhere. Add the deployment\'s `https://` and `wss://` origins there ([Security](/docs/ship/security)).',
  },
  'site-backend-url': {
    checks: 'The deployment the root page names in its inlined runtime config is production\'s (the URL `convex function-spec --prod` reports). Another deployment\'s URL (dev\'s, after a build with `.env.local`) fails; no deployment URL at all (a custom domain for the deployment) warns.',
    prodFails: 'the page talks to another deployment',
    prodOnly: true,
    why: 'An app built against dev serves production\'s visitors dev\'s data, signs them in there, and bills them nowhere.',
    fix: 'Build the app against production: set `NUXT_PUBLIC_BACKEND_URL` in the app host\'s production env to production\'s deployment, or build with `npx nuxt-backend deploy --build`; then redeploy the app ([Deployment](/docs/ship/deploy)).',
  },
  'agent-docs': {
    checks: 'Production\'s `/llms.txt`, where the app serves docs for agents (nuxt-llms configured, as Docus does, or listed as a module): a text document that starts with a heading passes; anything else warns. An app that neither declares nor serves it gets no finding.',
    prodOnly: true,
    why: 'Coding agents read `/llms.txt` to learn the app\'s docs; a declared one that is missing points them at nothing.',
    fix: 'Check the `llms` options in nuxt.config, and that the build ran its module.',
  },
  'convex-codegen': {
    checks: '`<functions dir>/_generated` exists.',
    why: 'Without codegen, the app has no typed API and the platform features no-op.',
    fix: 'Run `npx convex dev` (or `npx nuxt-backend dev`).',
  },
  'backend-file': {
    checks: '`<functions dir>/backend.ts` exists, calls `defineBackend`, and exports the packaged functions (`export * from \'nuxt-backend/api\'`, or a list of them), read from the source without running it; and no file of the 0.6 layout (`auth.ts`, `billing.ts`, `functions.ts`, the three `*.generated.ts` and the rest) is left beside it. No finding before there is a functions directory, or in Convex Auth mode. An app still laid out as 0.6 laid it out has no `backend.ts`, and the finding names `npx nuxt-backend upgrade`.',
    fails: 'the file is missing, calls no `defineBackend`, or exports no packaged function',
    why: 'Without the call every packaged function refuses with `unavailable`, and without the export the deployment has none of them. A 0.6 file left beside it deploys its functions a second time and builds its domain again.',
    fix: 'Run `npx nuxt-backend init` for a missing file. Move each 0.6 file\'s options into `defineBackend`, then delete the file ([Where the 0.6 files went](/docs/operate/releases/upgrade#where-the-06-files-went)).',
  },
  'config-file': {
    checks: '`<functions dir>/config.generated.ts` exists and holds the paths `nuxt.config` declares (`backend.pages`, `auth` included) and the brand and labels `app.config` sets (`backend.brand`, `backend.labels`), read as the module reads them. Missing or out of date warns. No finding before there is a functions directory, in Convex Auth mode, or when `nuxt.config` cannot be loaded.',
    why: 'The backend never reads either config: `backend.ts` and `auth.config.ts` pass the file\'s `config` to the package. Without it, or with an old one, the auth routes and the links in its emails point at other paths than the app serves, and its emails name the app otherwise than its pages.',
    fix: 'Run `npx nuxt-backend doctor --fix` (any `nuxt prepare`, `dev` or `build` writes it too), commit the file and push the functions.',
  },
  'managed-files': {
    checks: 'The three managed files, `convex.config.ts`, `auth.config.ts` and `http.ts`, each against this version\'s text (`convex.config.ts` mounts `persistentTextStreaming` only for an app that calls `ai.stream`). A managed file opens with `// nuxt-backend: managed <hash>`, the hash of the text under it as the package wrote it (white space, quotes, semicolons and trailing commas aside). It warns for a file that is missing, one that still hashes to its marker but holds another text than this version writes for the app, and one whose text no longer hashes to its marker: edited by hand. A file without the marker line is the app\'s own and passes. No finding before there is a functions directory, or in Convex Auth mode.',
    why: 'The CLI rewrites a managed file when a version changes it, so the mounts and routes a version adds arrive with it. An edited file is never rewritten, so a later version\'s changes do not arrive, silently.',
    fix: '`doctor --fix` writes a missing or stale file (`dev`, `deploy` and `upgrade` do too). For an edited one, delete its marker line to own it, or delete the file and run `npx nuxt-backend doctor --fix` to take the package\'s text back.',
  },
  'api-lock': {
    checks: '`<functions dir>/api.lock.json` lists the public functions the installed package deploys through `backend.ts` (every one with the star, the listed ones without it): each name with its kind and a hash of its `args` and `returns` validators, read from the package\'s own list.',
    fails: 'the lock is missing or unreadable, or a public function was added, removed or changed since it was written',
    otherwise: 'passes',
    why: 'One star makes a function public the moment a version adds it. The lock makes that a diff in a pull request, and doctor fails a version bump nobody reviewed.',
    fix: 'A missing lock: `npx nuxt-backend doctor --fix` writes it only when it is missing. A stale one: review the difference, run `npx nuxt-backend upgrade` (it rewrites the lock and prints each change) and commit the lock; `doctor --fix` never writes over it.',
  },
  'api-overrides': {
    checks: 'What `backend.ts` exports under a packaged function\'s name, which wins over the star: an internal packaged function (one of those the package schedules by name among them, such as `startFreePlan` or `runDelivery`) fails; a public one warns until `api.lock.json` lists it under `overrides`; a name two whole re-exports share fails. A name the file exports by name from `nuxt-backend/api` wins over every star, so it is no clash. What the rule cannot read is `api-exports`.',
    fails: 'an internal packaged function is overridden, or two whole re-exports share a name',
    prodFails: 'a public packaged function is replaced and `overrides` does not list it',
    why: 'The package and its CLI call their own internal functions, and would run the app\'s. A replaced public function changes what every page that calls it gets. Convex deploys a name two stars share from neither, and only the type checker says so.',
    fix: 'Rename the function, or export it by name rather than through `export *`. To keep a replaced public function, add its name to `overrides` in `api.lock.json`.',
  },
  'api-exports': {
    checks: 'What `api-overrides` could not check: each `export * from` in `backend.ts` whose module doctor cannot read (another package\'s, for one), and each name `api.lock.json` lists under `overrides` that the file no longer replaces. Either warns, naming the star or the entry.',
    why: 'A function of a module doctor cannot read may carry a packaged function\'s name and win over the star unseen. An `overrides` entry that replaces nothing would let a later replacement through without a word.',
    fix: 'Re-export a relative file, or export the module\'s functions by name, so doctor reads them. Delete a stale entry from `overrides`.',
  },

  'dev-script': {
    checks: 'Reported only when `scripts.dev` is `convex dev --start "nuxt dev"`, which never starts Nuxt on a new deployment.',
    why: 'Convex starts the command only after a successful push, and a new deployment lacks the env that push needs.',
    fix: '`doctor --fix` points it at `nuxt-backend dev`.',
  },
  'convex-config': {
    checks: '`convex.config.ts` mounts every component the scaffold\'s own mounts, plus each component the scaffold leaves out once a file of the functions directory imports it directly (the action cache, an aggregate, migrations, or `Crons` from `@convex-dev/crons`), and, when the `backend` mount forwards an `env` object of its own, forwards every name the component declares (`MONITORING_DSN` among them) and none of the names `0.2.0` removed (`EMAIL_TEST_MODE`, `MONITORING_ENVIRONMENT` and the rest). The list is read from the managed `convex.config.ts` of the installed version. A mount anywhere in the file counts, a branch included; a component marked `// nuxt-backend-unmounted: <name>` is left out on purpose. A file that does not parse warns.',
    fails: 'a missing component is already needed by a backend file (`components.<name>`, an option of `defineBackend` that reads it, or a direct import of one the scaffold leaves out), or the mount forwards a name `0.2.0` removed, which the deployment no longer declares, so the push fails',
    why: 'A project scaffolded by an earlier release lacks what later ones added, and the features that need it stay off; a component the code needs but nothing mounts fails the push.',
    fix: '`doctor --fix` adds each missing import and `app.use(…)` after the ones the managed file lists before it, and each missing forwarded name after the one the component declares before it, and deletes a forward `0.2.0` removed when it is the scaffold\'s own line (`NAME: app.env.NAME`, a comment ending the line going with it; one written another way stays, and it says so), keeping a BOM, CRLF line ends and comments. It mounts only on a top-level `defineApp()` variable, re-parses the result before writing it, and leaves alone, saying why: a file that does not parse, an app built in a function, an import it cannot match to a mount, a scaffold name mounted from another file, and an optional mount while its package is not installed.',
  },
  'function-contract': {
    checks: 'Every public function `api.lock.json` lists exists in `npx convex function-spec` as `backend:<name>`.',
    fails: 'any is missing',
    why: 'A composable whose function is gone reads `undefined` without an error.',
    fix: 'Push the backend (`npx nuxt-backend dev`, or `deploy` for production): the deployment runs another version. Keep `export * from \'nuxt-backend/api\'` in `backend.ts` ([Project files](/docs/reference/configuration/project-files)).',
  },
  'deployment-push-public-key': {
    checks: '`PUSH_PUBLIC_KEY` is set on the deployment: the public half of the web push key pair.',
    why: 'Without it the in-app inbox and email notifications work, but web push does not: `usePushSubscription` reads unsupported, and no push goes out.',
    fix: 'Run `npx nuxt-backend env push` (`--prod` for production), or `doctor --fix`: it generates the pair when the deployment has none, keeps the dev deployment\'s in `.env.local`, and gives production a pair of its own. See [Send web push notifications](/docs/build/email/notifications/web-push#create-the-keys).',
  },
  'deployment-push-private-key': {
    checks: '`PUSH_PRIVATE_KEY` is set on the deployment, as for `deployment-push-public-key`.',
    why: 'It signs every push and stays on the deployment. Without it web push is off, as without the public key.',
    fix: 'Run `npx nuxt-backend env push` (`--prod` for production). Never replace a pair a deployment has: browsers bind their subscriptions to its public key.',
  },
  'installable': {
    checks: 'The app is installable: `public/icon-192.png` and `public/icon-512.png` exist and app.config names the brand (`backend.brand.name`), so the module serves `/manifest.webmanifest`. A missing icon or brand name warns once the app reaches for it, with one icon in place; before that it passes and says what is missing. No finding for an app with a manifest of its own (a PWA module, or a manifest in `public/`).',
    why: 'iPhone and iPad take web push only from an app added to the Home Screen, and a browser offers the install only with a manifest and its icons.',
    fix: 'Add two square PNG icons with a solid background to `public/`, and set `backend.brand.name` in app.config. See [Make the app installable](/docs/build/email/notifications/web-push#make-the-app-installable).',
  },
  'deployment-monitoring-dsn': {
    checks: '`MONITORING_DSN` is set on the deployment. Unset on a dev deployment passes: the dev server\'s local error log stands in.',
    why: 'Without it the backend reports nothing: errors in its actions and its cron check-ins go nowhere.',
    fix: 'Add the DSN to `.env.local` and push it: `npx nuxt-backend env push --prod --yes`, or `doctor --fix` on a dev deployment.',
  },
  'monitoring-app': {
    checks: 'Where a DSN is visible to the app (`MONITORING_DSN`, or the `NEXT_PUBLIC_SENTRY_DSN` Sentry\'s Vercel integration sets), that `@sentry/nuxt` is installed for the module to wire it, at 11.10 or later, the first with the managed tunnel: an older one warns. Without a DSN it passes in dev; under `--prod` it warns, unless the app deploys to Vercel and its env is not here to read.',
    why: 'A DSN without the SDK, or no DSN at all, reports nothing from the browser or the Nuxt server; an SDK before 11.10 reports from the browser straight to the ingest, which ad blockers drop.',
    fix: 'Install it, `npm install @sentry/nuxt@^11.10.0`, and set the DSN where the app runs. The module wires it at the next build ([Monitoring](/docs/operate/monitoring)).',
  },
  'monitoring-source-maps': {
    checks: 'Reported only for an app that deploys to Vercel (a Vercel build, or a project linked with `vercel link`) with a DSN and the SDK: that `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT` are visible, the names Sentry\'s Vercel integration sets.',
    why: 'A build without them uploads no source maps, so stack traces stay minified, and no release is named.',
    fix: 'Install Sentry\'s Vercel integration; `vercel env pull .env.local` brings its names here to check.',
  },
  'monitoring-health': {
    checks: 'An anonymous request to production\'s health endpoint (`/api/backend/health`): its public shape, `{ status, capabilities }` with every capability in a known state and no `detail`, passes for `ok` and `degraded` and warns for `failing`. The detail shown to an anonymous caller fails; a `404`, another shape or no answer warns.',
    prodFails: 'it shows the capabilities\' detail to an anonymous caller',
    prodOnly: true,
    why: 'Uptime checks read the public shape; the detail names env names and findings, which only admins should see.',
    fix: 'Production shows the detail to everyone only when its `BACKEND_ENVIRONMENT` says `development`: name it `production` with `npx nuxt-backend env push --prod --yes --force BACKEND_ENVIRONMENT` (`env push` leaves a value already set unless forced).',
  },
  'monitoring-uptime': {
    notChecked: true,
    checks: 'Not checked: whether an uptime monitor asks production\'s health endpoint, as doctor reads no monitoring account. Reported once the endpoint answers its public shape ([`monitoring-health`](#monitoring-health)), as a pass that says so, with where to set one up; nothing before that.',
    prodOnly: true,
    why: 'The health endpoint answers anyone; without a monitor asking it, an outage is heard of when someone reports it.',
    fix: 'In Sentry: **Monitors**, **Add Monitor**, **Uptime**, at `https://<your site>/api/backend/health`, every minute ([Watch the health endpoint](/docs/operate/monitoring#watch-the-health-endpoint)). Any uptime service that GETs the URL works the same way.',
  },
  'monitoring-usage-alerts': {
    checks: 'Production\'s usage limits, as `npx convex deployment usage-limits list --prod --json` prints them: an active `warning` limit on some metric, and on `aiGatewayCostDollars` too when models go through the Convex AI Gateway (`@convex-dev/ai-sdk-provider` installed). A limit past its threshold warns. Limits that cannot be read pass, saying so.',
    prodOnly: true,
    why: 'The deployment cannot read its own usage, so the backend raises no alert for it: Convex\'s `warning` usage limit is the alert, an email to the team on a production deployment, before a bill or a `disable` limit that pauses the whole app.',
    fix: 'Set one with `npx convex deployment usage-limits set --prod --metric functionCalls --window month --type warning --limit <calls>`, and `--metric aiGatewayCostDollars` in dollars for the gateway ([Alerts](/docs/operate/monitoring#alerts)).',
  },
  'analytics-activation': {
    checks: 'The event kind of the app\'s own (`app.…`) that `defineBackend({ events: { activation } })` names in `backend/backend.ts` is recorded by another backend file. No activation named (an account\'s first `app.*` event counts) and a package kind say nothing.',
    why: 'The growth funnel counts a person\'s activation when that event is recorded for them. A kind nothing records leaves the activation step at zero ([Measure growth](/docs/build/growth/measure#name-your-activation-event)).',
    fix: 'Record the kind where a person first gets value, with `backend.events.recordBackendEvent(ctx, { type })`, or name the kind you already record.',
  },
  'monitoring-backend-exceptions': {
    checks: 'A reminder, never a failure: reported under `--prod`, or once `MONITORING_DSN` is on the deployment. Queries and mutations cannot post a report, so their errors are reported where they are called.',
    why: 'Only the backend\'s own exception reporting sees every exception of a query or a mutation, with its real message.',
    fix: 'Turn it on in the deployment\'s dashboard (a Pro plan setting); nothing to change in the app.',
  },
}

/** Every finding id, in report order: by capability, then as its group's file lists them. */
export const findingIds = () => Object.keys(FINDINGS)

/** When a finding fails, in dev and under `--prod`, as its entry says it; `prod` is left out where it is what dev says. */
function severities(entry, docs) {
  const dev = docs.prodOnly ? 'not checked' : docs.fails ? `fails when ${docs.fails}; otherwise ${docs.otherwise ?? 'warns'}` : 'warns'
  if (docs.passes) return { dev: 'passes' }
  if (docs.devOnly) return { dev, prod: 'not checked' }
  if (docs.prodFails) return { dev, prod: docs.fails ? `also fails when ${docs.prodFails}` : `fails when ${docs.prodFails}; otherwise warns` }
  if (entry.prod === 'fail') return { dev, prod: docs.prelaunch ? 'a warning fails, except before billing launches' : 'a warning fails' }
  if (docs.notChecked) return { dev, prod: 'passes, saying it was not checked' }
  return docs.prodOnly ? { dev, prod: 'warns' } : { dev }
}

/**
 * A finding's entry: what it checks, its severity in dev and under `--prod`,
 * why it matters and its fix. The docs MCP's `get-diagnostic` answers with it
 * (docs-mcp.mjs).
 */
export function findingEntry(id) {
  const entry = FINDINGS[id]
  const docs = FINDING_DOCS[id]
  if (!docs) throw new Error(`finding ${id} has no entry in FINDING_DOCS (scripts/docs-lookups/cli.mjs)`)
  const { dev, prod } = severities(entry, docs)
  return blocks(
    `### \`${id}\``,
    docs.checks,
    `**${entry.title}**. In dev: ${dev}.${prod ? ` Under \`--prod\`: ${prod}.` : ''}${entry.fixable ? ' `--fix` applies the fix.' : ''}`,
    `**Why it matters:** ${docs.why} **Fix:** ${docs.fix}${docs.verify ? ` ${docs.verify}` : ''}`,
  )
}

/** Every finding, grouped under its capability; a capability with no finding of its own is left out. */
export function diagnostics() {
  const extra = Object.keys(FINDING_DOCS).filter(id => !FINDINGS[id])
  if (extra.length) throw new Error(`FINDING_DOCS describes findings the registry lacks: ${extra.join(', ')}`)
  return blocks(CAPABILITY_NAMES.flatMap((capability) => {
    const ids = findingIds().filter(id => FINDINGS[id].capability === capability)
    return ids.length ? [blocks(`## \`${capability}\``, ids.map(findingEntry))] : []
  }))
}

/** The envelope's fields, `data` and its lists included, from its published JSON Schema. */
export function reportSchema() {
  const schema = JSON.parse(readFileSync(join(root, 'website/public/schemas/doctor.json'), 'utf8'))
  const rows = (properties, prefix) => Object.entries(properties).map(([name, property]) => [code(`${prefix}${name}`), property.description])
  return table(['Field', 'What it is'], [
    ...rows(schema.properties, ''),
    ...rows(schema.$defs.DoctorData.properties, 'data.'),
    ...rows(schema.$defs.ReportedCapability.properties, 'data.capabilities[].'),
    ...rows(schema.$defs.Finding.properties, 'data.findings[].'),
    ...rows(schema.$defs.EnvelopeError.properties, 'errors[].'),
  ])
}

/** The finding ids as the docs route table spells them, one per line, for its `/d/<id>` short links. */
export function findingIdsSource() {
  return [
    '/**',
    ' * The ids of the findings registry (src/diagnostics/findings/), in report order,',
    ' * written here by `pnpm docs:lookups` because this file imports nothing.',
    ' */',
    'export const FINDING_IDS = [',
    ...findingIds().map(id => `  '${id}',`),
    '] as const',
  ].join('\n')
}
