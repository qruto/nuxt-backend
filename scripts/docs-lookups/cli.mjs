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
import { blocks, code, list, table } from './markdown.mjs'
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

/** A command's contract, a paragraph each: what it may change, what the envelope's `data` holds, and what an exit code says here beyond the CLI's table. */
export function contractLine(path) {
  const contract = COMMAND_CONTRACTS.get(path)
  if (!contract) throw new Error(`\`${path}\` declares no contract (withContract in src/cli/)`)
  const exits = Object.entries(contract.exitCodes ?? {}).map(([exit, meaning]) => `${code(exit)}: ${clause(meaning)}.`)
  return blocks(
    `**Side effects:** ${describeSideEffects(contract)}.`,
    contract.data ? `**\`--json\`:** \`data\` is ${clause(contract.data)}.` : '',
    exits.length > 0 ? ['**Exit codes:**', list(exits)] : [],
  )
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
    checks: 'A backend site URL is configured. It is the site origin derived from `NUXT_PUBLIC_BACKEND_URL`, the `url` module option or `CONVEX_DEPLOYMENT`. For a custom domain, it is `NUXT_PUBLIC_BACKEND_SITE_URL`.',
    why: 'Without it the `/api/auth` proxy has no target, so nobody can sign in.',
    fix: 'The module derives it for you. Set `NUXT_PUBLIC_BACKEND_URL` to point at another deployment, or `NUXT_PUBLIC_BACKEND_SITE_URL` for a custom domain or a self-hosted backend.',
  },
  'deployment-env': {
    checks: 'The deployment env could be read at all (`npx convex env list`).',
    why: 'Every `deployment-*` check reads it. Without it, none of them can run.',
    fix: 'Run `npx convex dev` once to provision a deployment, then run `doctor` again.',
  },
  'deployment-backend-environment': {
    checks: '`BACKEND_ENVIRONMENT` is set on the deployment. It names the kind of deployment, which decides:\n\n- the email test mode and the billing sandbox\n- whether auth trusts local origins\n- whether sign-in codes appear in the logs\n- the environment that error reports name\n\nUnder `--prod`, doctor reads the value with `convex env get`, and never prints it. Passes for `production`. Warns for `sandbox`, which a demo or staging app sets on purpose, and for a value that is none of the four. Fails for `development` or `preview`, or when it is not set.',
    prodFails: 'it is not set, or says `development` or `preview`',
    why: 'Without it, every provider stays in its test mode. Mail reaches only the email provider\'s test addresses, checkout takes test cards, and nobody pays. A `development` value on production also trusts local origins and logs sign-in codes.',
    fix: 'Run `npx nuxt-backend env push` (`--prod` for production). It derives the value from the deployment\'s kind, and `doctor --fix` does the same. For a demo or staging app, set `sandbox` by hand: `npx convex env set --prod BACKEND_ENVIRONMENT sandbox`.',
  },
  'env-defaults': {
    checks: 'The project\'s preview env defaults hold `AUTH_SECRET` and `SITE_URL`, so a new preview deployment\'s first push goes through. Not checked with `--prod`, or when the defaults cannot be read.',
    why: 'A preview deployment starts with nothing but those defaults, and the push fails without the required pair.',
    fix: 'Run `npx nuxt-backend env push --defaults preview --site-url <url>`, or fill the preview\'s env in its build ([Preview deployments](/docs/reference/cli#preview-deployments)).',
  },
  'auth-secret': {
    checks: '`AUTH_SECRET` is set on the deployment, or visible locally, at least 32 characters and not a placeholder.',
    fails: 'it is too short or a placeholder',
    why: 'It signs sessions and encrypts the keys that sign the session tokens. With a weak one, sessions can be guessed.',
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
    fix: 'On a dev deployment, `npx nuxt-backend env push` generates it. Set it yourself everywhere else.',
  },
  'deployment-site-url': {
    checks: '`SITE_URL` is set on the deployment.',
    fails: 'it is not set',
    why: 'A deploy fails without it.',
    fix: 'On a dev deployment, `npx nuxt-backend env push` gives it a default. Pass `--site-url` everywhere else.',
  },
  'page-paths': {
    checks: 'The deployment uses the same page paths as your `nuxt.config`. Doctor compares `paths` from the deployed `backend:authConfig` with `backend.pages`, `auth` included. They cover the auth route and the invitation, keep-account, security, waitlist, login, unsubscribe, report, settings and privacy pages.\n\nPaths differ when the deployed code is older than the generated `config.generated.ts`. They also differ when `backend.ts` does not pass its `config` to `defineBackend`, or `auth.config.ts` to `defineAuthConfig`. No finding when the deployment or `nuxt.config` cannot be read.',
    fails: 'any path differs',
    why: 'With a different auth route, the proxy calls routes the deployment does not serve, so nobody can sign in. With a different page path, the email that links to that page opens a 404.',
    fix: 'Pass the generated `config` to `defineBackend` and `defineAuthConfig`, as the scaffold does. Then let `npx convex dev` push, or deploy.',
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
    why: 'Without it, mail comes from the provider\'s onboarding sender, which delivers only to its test addresses and the account owner. Sign-in codes, invitations and gifts to anyone else are refused.',
    fix: 'Set a sender on your verified domain, such as `Acme <hello@acme.com>`, and push it (`npx convex env set --prod EMAIL_FROM` on production).',
  },
  'deployment-email-webhook-secret': {
    checks: '`EMAIL_WEBHOOK_SECRET` is set on the deployment.',
    why: 'Without it, delivery events are refused and `useEmailStatus` stays at `sent`.',
    fix: 'Run `npx nuxt-backend email sync`, which stores the webhook\'s secret there, or `doctor --fix`.',
  },
  'email-webhook-route': {
    checks: 'The deployment serves `/email/events`. Doctor sends it an unsigned, empty POST on the site URL. Passes on any 4xx other than `404`: the route is mounted and refused the request. Fails on `404`: the route is not mounted.\n\nWarns on `503`: the route is mounted, but refuses every delivery because its secret is not set. Warns too on any other status, or when the site cannot be reached.',
    fails: 'the route answers `404`',
    why: 'The provider delivers its events to this route. If it is not mounted, every delivery is lost.',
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
    checks: 'The deployment serves `/billing/events`. Doctor sends it an unsigned, empty POST on the site URL. Passes on any 4xx other than `404`: the route is mounted and refused the request. Fails on `404`: the route is not mounted.\n\nWarns on `503`: the route is mounted, but refuses every delivery because its secret is not set. Warns too on any other status, or when the site cannot be reached.',
    fails: 'the route answers `404`',
    why: 'The provider delivers its events to this route. If it is not mounted, entitlements never refresh on their own.',
    fix: 'Keep the managed `backend/http.ts`, which mounts it once `backend.ts` sets `billing`, and run `billing sync`.',
  },
  'billing-webhook-enabled': {
    checks: 'Whether the billing provider still delivers to the deployment\'s `/billing/events` endpoint, read with the token visible here. Polar turns an endpoint off after 10 failed deliveries in a row. No finding without a token, or before `billing sync` made the endpoint.',
    why: 'An endpoint that is off receives nothing. Subscriptions, orders and refunds never reach the deployment, and entitlements go stale.',
    fix: 'First fix what made the deliveries fail: `billing-webhook-route` says whether the route answers. Then run `npx nuxt-backend doctor --fix`. Once the route answers the probe, it turns the endpoint back on after you confirm. You can then [replay](/docs/ship/security/webhooks#replay-a-delivery) what Polar held back.',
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
    checks: 'The provider\'s meter has the overage that the credit ledger recorded more than an hour ago. Overage is the units an entity\'s credits could not cover. The package sends it to the meter with `usage.ingest`, and tries again every ten minutes until the meter takes it. The ledger grants credits and keeps the balance, so doctor compares no balance.\n\nOn Polar, with `BILLING_ACCESS_TOKEN` in the env, doctor also compares each meter\'s total with what the ledger sent. Under `--prod`, it reads the token from the process env only. A meter that sums a property compares units, and one that counts events compares the number of spends. Totals cover whole UTC days, from the day after the ledger\'s first spend on that meter to the end of yesterday, a year at most. Until one such day has passed, there is nothing to compare.\n\nWarns when overage is late, or when a total differs. Passes as not applicable when no spend goes to a provider meter: Stripe, Dodo and Creem keep none. No finding when the deployment cannot be read. The totals are left out when the provider cannot be read, or when the deployment holds more than 400,000 sent spends.',
    why: 'Balances stay right, because the ledger keeps them. The provider\'s usage reports and any usage-based price follow the provider\'s own figure. That figure is too low while overage is late, and too high when the meter took usage the ledger never sent.',
    fix: 'For late overage, read the `billing.meter_mirror_failed` lines in the deployment\'s logs (`npx convex logs`) for the provider\'s answer. A revoked token or a deleted meter stops the sending until you fix it. After that, it catches up on its own.\n\nFor totals that differ, look for events your own code ingests under the meter\'s event name, because the meter counts them too. A small surplus is expected after an account is erased: its spends stay at the provider and leave the ledger.',
  },
  'billing-effects': {
    checks: 'No billing effect has run out of tries. An effect is work a billing delivery starts in the rest of the app: an activity entry, an email, a gift, a referral or your `billing:event` hook. Warns when the backend component\'s `billingEffects` table has a `failed` row, one that failed all five tries.\n\nOn dev, it lists each kind with its `errorCode` and how many there are. Under `--prod`, it gives only the number. It never names an account, an order or a subscription. No finding when the deployment cannot be read.',
    why: 'The delivery, its records and its credits are kept. But until the effect runs again, someone is missing an email or a gift, or your hook has not heard of the change.',
    fix: 'Read the `billing.effect_failed` warnings in the deployment\'s logs (`npx convex logs`) for the error of each try, and fix its cause first. Then run `npx nuxt-backend doctor --fix` (with `--prod` for production). Once you confirm, it runs them all again. Each continues at the step that failed, so nothing is done twice, and the emails, gifts and hooks still owed go out.\n\nAn effect more than two hours old leaves out what is out of date. It skips an abandoned checkout\'s email and the soft opt-in\'s topics. It also skips notifications and emails about a failed payment, a cancellation, or a plan\'s start or end that no longer holds.\n\nThe activity trail still gets its entry, dated when the change happened. Your hook hears of every change. Compare `event.subscription` or `event.order`, which are read as they are now. An effect that fails again gets five more tries, then is listed again.',
  },
  'billing-unreadable': {
    checks: 'Every billing delivery of the last 30 days could be read. Warns when the backend component\'s delivery log holds one that could not. Its event named an order, a subscription or a refund that the package could neither parse nor read back by id.\n\nIt says how many there are and when the last one came. It names up to 10 of the objects by the provider\'s own ids, and never names an account. No finding when the deployment cannot be read.',
    why: 'The provider got a success answer, so it does not send the event again. A paid order, a refund or a plan change may be missing from your records until you send it again.',
    fix: 'Send each one again from the webhook log in the provider\'s dashboard. The first try did not count, so the delivery is handled in full. Once it is read, it leaves this list.\n\nA subscription can also be read again with `npx nuxt-backend billing resync` (with `--prod --yes` for production). An order or a refund cannot. If one stays unreadable after that, report it as a bug, with the event\'s type.',
  },
  'billing-sweep-handle': {
    checks: 'The backend component holds no handle for a sweep your app no longer has. Warns when it still holds the gift or referral sweep\'s handle after `backend.ts` dropped the `billing` or `referrals` key. Doctor reads this with one query of the component\'s tables. No finding when the deployment cannot be read, or when the options cannot be read from the source.',
    why: 'The component calls the handle\'s function every hour it has work, and that function now refuses with `unavailable`. The sweep fails every hour, and the gifts or rewards it would deliver wait.',
    fix: 'Put the key back in `defineBackend`. To drop the domain for good, delete the table\'s one row in the backend component\'s data (`npx convex dashboard`). Nothing removes it for you.',
  },
  'billing-organization': {
    checks: 'The billing provider accepts the `BILLING_ACCESS_TOKEN` visible here. Doctor asks the environment that `BACKEND_ENVIRONMENT` names: the provider\'s production for `production`, its sandbox for anything else.\n\nWarns when the deployment holds `BILLING_ACCESS_TOKEN` and the env here does not. The provider checks were skipped then, and the finding says how to run them. Under `--prod`, only the process env counts.\n\nWarns too when doctor cannot tell which provider the token is for, because it then sends the token to none. That happens in three cases:\n\n- `BILLING_PROVIDER` is a name the package does not know.\n- `BILLING_PROVIDER` is not set beside the token, and the deployment cannot be read.\n- The token is production\'s, and only `.env.local` names a provider.',
    why: 'The checks of the provider\'s settings below need the token, and are skipped without it.',
    fix: 'Create a token for the environment you sync. The provider refuses an expired token, or one from the other environment.\n\nIf only the deployment holds the token, run doctor with it in the env: `BILLING_ACCESS_TOKEN=<the deployment\'s token> npx nuxt-backend doctor --only billing`. If the provider is not settled, set `BILLING_PROVIDER` beside the token.',
  },
  'billing-customer-mapping': {
    checks: 'Polar knows the customers your deployment links to its billing entities. Doctor asks for the first ten, one by one, with the `BILLING_ACCESS_TOKEN` it reads here (from the process env only under `--prod`). No finding without a token, or when the deployment or the provider cannot be read.',
    why: 'The backend links an entity to its customer once. If `BILLING_ACCESS_TOKEN` moves to another organization, such as a new sandbox, the provider knows none of the linked customers. It then refuses the portal and plan changes of each of those entities.',
    fix: 'On a dev deployment, run `npx nuxt-backend billing reset`. It syncs the catalog to the token\'s organization, clears the deployment\'s billing data and puts every billing entity back on the free plan. On production, point `BILLING_ACCESS_TOKEN` back at the organization the data came from. That works on dev too.',
  },
  'billing-multiple-subscriptions': {
    checks: 'The provider allows one active subscription per customer when the catalog has several plans, or a free plan beside a paid one.',
    why: 'With several allowed, a customer can hold two plans at once, and the plan-change flow cannot tell which to change. Every billing entity holds the free plan when the catalog has one. A checkout outside the package then leaves a customer on two plans.',
    fix: 'Turn off multiple subscriptions in the provider\'s organization settings, or set `multipleSubscriptions` on purpose.',
  },
  'billing-proration': {
    checks: 'How Polar\'s customer portal settles a plan change (the organization\'s proration setting), while it offers plan changes and the catalog has several prices.',
    why: 'The setting affects only the portal, because your app sets how its own plan switches are settled. On `invoice` or `prorate`, a switch to a cheaper plan in the portal starts at once. The customer gets part of the money back and keeps the period\'s credits.',
    fix: 'In Polar\'s subscription settings, choose **Prorate upgrades, schedule downgrades**.',
  },
  'billing-feature-grace': {
    checks: 'The grace period the provider keeps a plan\'s features for after its subscription ends (Polar\'s benefit revocation grace period), when the catalog has features.',
    why: 'With a grace period, the provider\'s customer portal keeps listing a plan\'s features after its subscription ends.',
    fix: 'Set the grace period to zero, or keep it on purpose.',
  },
  'billing-trial-abuse': {
    checks: 'Trial abuse prevention is on when a plan has a trial.',
    why: 'Without it, one customer can start the same trial again and again.',
    fix: 'Run `npx nuxt-backend doctor --fix`, which turns trial abuse prevention on at the provider after you confirm. You can also turn it on in the provider\'s organization settings.',
  },
  'billing-customer-emails': {
    checks: 'The provider sends its own customer emails. They cover a confirmed order, a subscription, a renewal, a failed payment and a cancelled or ended subscription. The provider\'s renewal and trial reminders must be on too.',
    why: 'The app shows billing, gift and referral events only in the app, and never emails a copy of what the provider sends. With these off, a renewal charge or a failed payment reaches nobody who is away from the app. A yearly renewal or the end of a trial comes without a reminder.',
    fix: 'Run `npx nuxt-backend doctor --fix`. It turns the emails on at the provider after you confirm, and never turns them off. You can also turn them on in the provider\'s dashboard, under Settings, Customer notifications.',
  },
  'billing-portal': {
    checks: 'The customer portal offers plan changes when the catalog has several plans.',
    why: 'Without it, `<BillingPortalLink>` opens a portal where the customer cannot switch plans.',
    fix: 'Turn on plan changes in the provider\'s customer portal settings.',
  },
  'billing-checkout-links': {
    checks: 'No checkout link made in the provider\'s dashboard sells a product of the catalog (an archived product sells nothing). The package never makes one. No finding when the token may not read the organization\'s checkout links.',
    why: 'A purchase through such a link names no billing entity. The provider creates a customer from the buyer\'s email, which the app links to nobody. The buyer pays and the app grants nothing, or the buyer ends up with a second plan beside the free one.',
    fix: 'Delete those links in the provider\'s dashboard. Link to your app\'s pricing page instead, whose checkout names the billing entity.',
  },
  'billing-currency': {
    checks: 'Every plan and pack the catalog sells has a price in the organization\'s default presentment currency, whatever currency the catalog pins. The free plan and a plan\'s pass are left out, because the sync gives them a zero price in that currency.',
    why: 'The provider creates no product without a price in that currency. `billing sync` therefore refuses the catalog before it creates anything, and a plan or pack added later is never created.',
    fix: 'Add the currency to those prices in `billing.catalog.ts` (`prices: { usd: …, eur: … }`) and run `npx nuxt-backend billing sync`. Or make the catalog\'s currency the organization\'s default in the provider\'s dashboard.',
  },
  'billing-plan-features': {
    checks: 'Every plan product that exists carries the plan\'s features. Credits are no benefit: the credit ledger grants them. A product not made yet is left to the sync.',
    why: 'The sync finds a product by its key and keeps the features it was created with. A feature is missing when the catalog added it later, or when another app\'s catalog on the same organization left it off. Subscribers do not get it until it is attached.',
    fix: 'Run `npx nuxt-backend billing sync`. It attaches the missing feature to the plan\'s product, and the provider grants it to current subscribers too.',
  },
  'billing-catalog-drift': {
    checks: 'On Polar, every plan and pack product has the price the catalog gives it, in each currency both name. A retired plan is not checked, and a product that does not exist yet is left to the sync. On Stripe, Dodo and Creem you map your own products by id, and doctor reads no price there.',
    why: 'Customers pay the provider\'s price, while the pricing page shows the catalog\'s. The two differ after a price changes in the catalog or in the provider\'s dashboard. The sync adds a new currency to a product and updates its trial, but it never changes an existing amount, because orders refer to that price.',
    fix: 'Set `billing.catalog.ts` back to the prices the provider sells at. Or rename the key, which publishes a new product at the catalog\'s price. [Sync](/docs/build/billing/catalog#sync) reports drift and never fixes it: `npx nuxt-backend billing sync --dry-run` lists the same differences.',
  },
  'billing-credit-features': {
    checks: 'On Polar, no product of this app\'s catalog still carries a `meter_credit` benefit the package attached (`managedBy` in its metadata) before the credit ledger granted credits. A benefit of your own is never counted.',
    why: 'The credit ledger grants the credits of a plan or a pack, and the app spends the ledger\'s balance. A package credit benefit left on a product makes the provider grant the same credits again on its own meter. Nothing in the app reads that balance.',
    fix: 'Run `npx nuxt-backend billing sync`. It removes the package\'s credit benefits from the products this app sells, lists each one, and never touches a benefit of your own. With `--dry-run`, it lists them and changes nothing.',
  },
  'billing-catalog-missing': {
    checks: 'The catalog exists once billing is set up. Warns when `BILLING_ACCESS_TOKEN` is set here or on the deployment, or `BILLING_PROVIDER` is set here, and `backend/billing.catalog.ts` declares no catalog.',
    why: 'Every provider sells from the catalog in your code. Without one the deployment runs, but nothing is for sale and the pricing page is empty.',
    fix: 'Declare the plans and packs in `backend/billing.catalog.ts` ([Catalog](/docs/build/billing/catalog)), then run `npx nuxt-backend billing sync`.',
  },
  'billing-gift-products': {
    checks: 'On Polar, every plan offered as a gift (`gift: { months }`) has a private one-time gift product per length, with none of the plan\'s benefits.',
    why: 'A person who buys a plan as a gift buys its gift product for that length. The backend records the pass itself, so no other product is needed. Without the product, that gift is refused. A public one offers the plan where nobody should buy it, and one with benefits grants them to the buyer instead of the recipient.',
    fix: 'Run `npx nuxt-backend billing sync`, which creates the missing products. In the provider\'s dashboard, make a public one private and detach any benefit.',
  },
  'billing-feature-flags': {
    checks: 'Every catalog feature is the provider\'s native feature flag.',
    why: 'The customer portal lists one of another type as a note, not as a feature. `useFeatures().has(key)` works either way: it reads the catalog.',
    fix: 'Delete it in the provider\'s dashboard, then run `npx nuxt-backend billing sync`, which makes it a feature flag.',
  },
  'billing-promotion-limits': {
    checks: 'Every catalog discount with a `code` (a public promotion) has a `perCustomer` limit, a `maxRedemptions` cap and an `endsAt`. No finding when the catalog has no discounts.',
    why: 'Coupon sites list public codes. Without limits, anyone who finds one can redeem it, any number of times, for as long as it runs.',
    fix: 'Add the missing limits to the discount in `billing.catalog.ts`, then run `npx nuxt-backend billing sync`.',
  },
  'billing-promotion-portal': {
    checks: 'No `forever` discount is limited to some plans while the customer portal changes plans. No finding when the catalog has no discounts, or when the provider can\'t be read.',
    why: 'The provider keeps a subscription\'s discount across any plan change. A customer who switches plans in the portal takes a discount meant for one plan to another.',
    fix: 'Turn off plan changes in the provider\'s customer portal settings, and switch plans through your own checkout. Or give the discount a `once` or `{ months }` duration.',
  },
  'agent-files': {
    checks: 'The files that guide coding agents match the installed version. Doctor checks three things:\n\n- `AGENTS.md` holds the `nuxt-backend` section this version writes, or the version-free one the templates ship, between one pair of markers.\n- `.mcp.json` has the `nuxt-backend` server, which is the developer MCP server.\n- Every `nuxt-backend` skill in `.agents/skills/`, and every separate copy in `.claude/skills/`, matches one this version ships. Line endings and dotfiles don\'t count.\n\nPasses with a note when there is no `AGENTS.md`, or when some or all of the skills are missing.',
    why: 'The section points coding agents at the skills in `node_modules`, which match the installed version. Agents also read the copies in `.agents/skills/` on their own. A stale copy, or a skill this version no longer ships, gives them names from another version.',
    fix: 'Run `npx nuxt-backend init --agents`. It rewrites only the section, adds the developer MCP server, and replaces the stale skill copies. It deletes a copy only when the package has retired that skill. Delete or rename any other `nuxt-backend-*` skill the finding names yourself.\n\nIf your `skills-lock.json` lists a skill, the skills CLI manages it and `init` leaves it alone. To reinstall this version\'s skills, run `npx skills add ./node_modules/nuxt-backend/skills --skill \'*\' -y`. If the markers don\'t pair up, first keep one start and one end marker around the section, or delete every marker.',
  },
  'env-example': {
    checks: 'Your `.env.example` lists the names your app needs, and none that nothing reads. Warns, naming each one, in two cases:\n\n- **A name is missing.** The package lists it for a capability your app uses, and your file has it neither set nor commented out (`# NAME=`).\n- **A name is unused.** The package does not read it, and no source, config or `.github` workflow file of your app names it. Names with a platform, Nuxt or host prefix (`CONVEX_`, `NUXT_`, `NITRO_`, `VERCEL_`, `SENTRY_`, …) are never reported.\n\nA capability counts as used when `.env.example` lists one of its names, or `.env`, `.env.local` or the shell sets one. An app that dropped billing is therefore not asked for billing names. The backend\'s own names always count.\n\nNo finding without a `.env.example`. If the file cannot be read, doctor warns and still runs the other checks.',
    why: 'A person or an agent setting up the app learns from this file what to set. It goes out of date as the package changes. Nobody sets a name a new release reads if your copy lacks it, and a name nothing reads any more still asks for a value.',
    fix: 'Add each missing name as `# NAME=` under its group, as the package\'s own file lists it ([Environment variables](/docs/reference/configuration/environment-variables)). Remove each name nothing reads. A name that a tool outside the app\'s code reads can stay, and the warning keeps naming it.',
  },
  'name-collisions': {
    checks: 'Components and composables of your app that share a name with one the package or its Convex module registers. Doctor reads `app/components/`, with the names Nuxt gives them, and the top level of `app/composables/` and `app/utils/`. Always passes: the message lists each shared name and its file.',
    passes: true,
    why: 'Giving a component the same name is how an app swaps a [part](/docs/reference/components/parts), so a shared name is often intended. If it is an accident, your component or composable hides the package\'s in that app.',
    fix: 'Do nothing if you meant it. Otherwise, rename yours.',
  },
  'bundle-duplicates': {
    checks: 'The Convex bundle holds one copy of each package. Doctor never runs the analyzer. It reads the last `npx nuxt-backend analyze` run from `node_modules/.cache/nuxt-backend/analyze.json`. Warns for each package bundled more than once (the `duplicate-package` insight), with the size you would save.\n\nA package that every component bundles again is not reported, because Convex bundles each component on its own. No finding before the first run, or when a lockfile is newer than the run, because the install has changed since.',
    why: 'The deployment pushes and loads every copy. Two versions of one package, installed under different dependencies, are bundled twice.',
    fix: 'Dedupe the install (`pnpm dedupe`), or use the version in your code that the dependency uses. Then run `npx nuxt-backend analyze --only convex` again, which names each copy and what imports it ([See what is inside your bundles](/docs/test/doctor#see-what-is-inside-your-bundles)).',
  },
  'ai-stream-route': {
    checks: 'The deployment serves `/ai/stream`. Doctor sends it an unsigned, empty POST on the site URL, once `backend/backend.ts` sets `ai`. Passes on any 4xx other than `404`: the route is mounted. Fails on `404`: the route is not mounted. Warns on any other status, or when the site cannot be reached.',
    fails: 'the route answers `404`',
    why: '`useAiStream` starts its streams there.',
    fix: 'Keep the managed `backend/http.ts`, which mounts it once `backend.ts` sets `ai`.',
  },
  'ai-components': {
    checks: '`convex.config.ts` mounts the components that `ai.chat` and `ai.knowledge` run on. Doctor reads this from the source. Warns when a mount is missing:\n\n- A backend file that declares a chat needs `app.use(agent)`, from `@convex-dev/agent/convex.config`.\n- One that declares a knowledge store needs `app.use(rag)`, from `@convex-dev/rag/convex.config`.',
    why: 'Your app mounts the Agent and RAG components itself. Without the mount, every chat message and every knowledge call is refused (`unavailable`).',
    fix: '`pnpm add @convex-dev/agent` (or `@convex-dev/rag`), then import its `convex.config` and `app.use` it in `backend/convex.config.ts`.',
  },
  'ai-spend-limit': {
    checks: 'A public demo caps what its AI spends in a day. Checked under `--prod` only, when production\'s `BACKEND_ENVIRONMENT` is `sandbox`. Passes when `defineBackend({ ai })` sets a `spendLimit`, read from the source. Warns when it does not. No finding off a sandbox, or for a backend without the `ai` key.',
    prodOnly: true,
    why: 'Anyone may sign up to a demo, and its model calls cost real money. A sandbox therefore refuses every metered call, stream, job and chat reply (`not_ready`, reason `no_budget`) until a daily limit is set.',
    fix: 'Set `defineBackend({ ai: { spendLimit: { usdPerDay } } })` in `backend/backend.ts` ([Cap the daily spend](/docs/build/ai/models#cap-the-daily-spend)).',
  },
  'ai-gateway-budget': {
    checks: 'Something caps production\'s model spend in dollars. Passes when the `ai` key sets a `spendLimit`, read from the source. Warns when it does not. Doctor reads no Convex team or Vercel account, so it cannot check a gateway\'s own cap. The finding names each gateway your calls use, and says how to set its cap.\n\nDoctor works out the gateways from `defineBackend({ ai: { gateway, routes } })`. In each order, it takes the first gateway that answers on production:\n\n- the Convex AI Gateway, on Convex Cloud with `@convex-dev/ai-sdk-provider` installed\n- the Vercel AI Gateway, with `AI_GATEWAY_API_KEY`\n\nCalls pinned to a region use only the Vercel AI Gateway, once production holds its key. No finding on a sandbox ([`ai-spend-limit`](#ai-spend-limit)) or for a backend without the `ai` key. There is none either when no model call reaches a gateway: [`deployment-ai-gateway-api-key`](#deployment-ai-gateway-api-key) says why.',
    prodOnly: true,
    why: 'Credits cap what each workspace spends at your prices. A cap in dollars is the last limit, whatever those prices are. The Convex usage limits don\'t replace it: `warning` ([`monitoring-usage-alerts`](#monitoring-usage-alerts)) only sends an email, and `disable` pauses the whole deployment.',
    fix: 'Set `defineBackend({ ai: { spendLimit: { usdPerDay } } })` in `backend/backend.ts`, which pauses only AI ([Cap the daily spend](/docs/build/ai/models#cap-the-daily-spend)). Then cap each gateway ([Cap what the gateway spends](/docs/build/ai/models/gateway#cap-what-the-gateway-spends)). For Convex, set the team\'s spending limit on its billing page. For Vercel, set a budget with `vercel ai-gateway budgets set`.',
  },
  'ai-moderation-images': {
    checks: 'The image checks your backend asks for can run. It asks for them with `images` in an `ai.moderate` or `ai.requireSafe` call, or in a `moderate` option. The default classifier for images, Llama Guard 4, answers through either gateway.\n\nWarns when `defineBackend({ ai: { inferenceRegion } })` pins a region, because Llama Guard 4 has no host there. The default is then `openai/gpt-oss-safeguard-20b`, which reads only text. Passes when you name your own classifier in `moderation.model`, or an image provider in `moderation.contentSafety`.',
    why: 'When the classifier cannot read images, the check is refused as unchecked (`unavailable`, reason `not_configured`) rather than passed. Every upload checked that way is refused.',
    fix: 'Name an [image provider](/docs/build/ai/content-safety/providers) in `defineBackend({ ai: { moderation: { contentSafety } } })`. Or name a classifier in `defineBackend({ ai: { moderation: { model } } })` that reads images and has a host in the region. See [Content safety](/docs/build/ai/content-safety).',
  },
  'ai-moderation-providers': {
    checks: 'The moderation providers in `defineBackend({ ai: { moderation } })` cover what your app needs. A provider is `azure`, `openai`, `arachnid-shield` or one of your own. Passes when a backend file names none. Warns in two cases:\n\n- The backend checks images and has no known-abuse match.\n- `defineBackend({ ai: { inferenceRegion: \'eu\' } })` pins processing to the EU, and `azureContentSafety({ region })` names no EU region.',
    why: 'Without a known-abuse match, an upload of known child sexual abuse material reaches the other providers. An Azure resource outside the EU processes images there.',
    fix: 'Add `knownAbuse: { provider: \'arachnid-shield\' }`. Create the Content Safety resource in an EU region and name it. See [Choose moderation providers](/docs/build/ai/content-safety/providers).',
  },
  'deployment-content-safety-endpoint': {
    checks: '`CONTENT_SAFETY_ENDPOINT` is set on the deployment. It is needed once a backend file names `azure` for `contentSafety` in `defineBackend({ ai: { moderation } })`. Passes when no provider reads it.',
    why: 'Without it, the provider refuses every check (`unavailable`, reason `not_configured`). The content it would check is then refused as unchecked.',
    fix: 'Add `CONTENT_SAFETY_ENDPOINT` to `.env.local` and run `npx nuxt-backend env push` (`--prod` for production). See [Choose moderation providers](/docs/build/ai/content-safety/providers).',
  },
  'deployment-content-safety-key': {
    checks: '`CONTENT_SAFETY_KEY` is set on the deployment. It is needed once a backend file names `azure` for `contentSafety` in `defineBackend({ ai: { moderation } })`. Passes when no provider reads it.',
    why: 'Without it, the provider refuses every check (`unavailable`, reason `not_configured`). The content it would check is then refused as unchecked.',
    fix: 'Add `CONTENT_SAFETY_KEY` to `.env.local` and run `npx nuxt-backend env push` (`--prod` for production). See [Choose moderation providers](/docs/build/ai/content-safety/providers).',
  },
  'deployment-second-opinion-key': {
    checks: '`SECOND_OPINION_KEY` is set on the deployment. It is needed once a backend file names `openai` for `secondOpinion` in `defineBackend({ ai: { moderation } })`. Passes when no provider reads it.',
    why: 'Without it, the provider refuses every check (`unavailable`, reason `not_configured`). The content it would check is then refused as unchecked.',
    fix: 'Add `SECOND_OPINION_KEY` to `.env.local` and run `npx nuxt-backend env push` (`--prod` for production). See [Choose moderation providers](/docs/build/ai/content-safety/providers).',
  },
  'deployment-known-abuse-key': {
    checks: '`KNOWN_ABUSE_KEY` is set on the deployment. It is needed once a backend file names `arachnid-shield` for `knownAbuse` in `defineBackend({ ai: { moderation } })`. Passes when no provider reads it.',
    why: 'Without it, the provider refuses every check (`unavailable`, reason `not_configured`). The content it would check is then refused as unchecked.',
    fix: 'Add `KNOWN_ABUSE_KEY` to `.env.local` and run `npx nuxt-backend env push` (`--prod` for production). See [Choose moderation providers](/docs/build/ai/content-safety/providers).',
  },
  'deployment-ai-gateway-api-key': {
    checks: 'Every `provider/model` id your backend names has a gateway that can serve it. Doctor reads the ids written as strings in a `model` option or a `ctx.model()` call. It does not read an id built at run time. Passes when no model is named.\n\nThe gateway comes from the order in `defineBackend({ ai: { gateway } })`:\n\n- **Default order.** The Convex AI Gateway answers on Convex Cloud, on a paid plan with `@convex-dev/ai-sdk-provider` installed. `AI_GATEWAY_API_KEY` is optional there.\n- **`gateway: \'vercel\'`.** It needs `AI_GATEWAY_API_KEY` everywhere, and warns without it.\n- **`gateway: \'convex\'`.** It never reads the key. It warns without the provider package, on an anonymous local deployment and on a self-hosted one. A local deployment linked to a project passes, on that team\'s plan.\n\nWarns that the route is not checked when the order is not a literal doctor can read. Examples are a variable, the shorthand `{ gateway }`, an empty list, spread options, and two `defineBackend` calls that differ.',
    why: 'When no gateway in the order can serve the deployment, every call to a named model is refused. Convex runs actions on its own servers, never on Vercel. The Vercel AI Gateway\'s keyless sign-in does not work there, so it needs the key.',
    fix: 'For the Vercel AI Gateway, create a key in its dashboard and add it to `.env.local`. Push it with `npx nuxt-backend env push`, or `doctor --fix`. Production needs its own key, with its own budget: `npx convex env set --prod AI_GATEWAY_API_KEY`. `env push --prod` never sends the one in `.env.local`.\n\nFor the Convex AI Gateway, install `@convex-dev/ai-sdk-provider` and use Convex Cloud on a paid plan. See [Choose a gateway](/docs/build/ai/models/gateway#choose-a-gateway).',
  },
  'deployment-provenance-private-key': {
    checks: '`PROVENANCE_PRIVATE_KEY` is set on the deployment. It is needed once a backend file turns provenance on, with a `ctx.storeImage` call or `defineBackend({ ai: { provenance } })` set to anything but `false`. Passes while provenance is off.',
    why: 'It signs the C2PA manifest that `ctx.storeImage` writes into every generated image. Without it, images carry only the IPTC source type and no signed manifest (`ai.provenance_unsigned`). For production, the EU AI Act expects the machine-readable marking that manifest gives.',
    fix: 'Run `npx nuxt-backend env push` (`--prod` for production), or `doctor --fix`. When `.env.local` has no key, it generates one with its certificate, keeps both there and sets them on the deployment. See [Label AI-generated content](/docs/build/ai/provenance#the-signing-key).',
  },
  'deployment-provenance-certificate': {
    checks: '`PROVENANCE_CERTIFICATE` is set on the deployment. It is needed in the same cases as `deployment-provenance-private-key`: once a backend file turns provenance on.',
    why: 'Each manifest includes the certificate chain that verifies its signature. Without it, nothing is signed.',
    fix: 'Run `npx nuxt-backend env push` (`--prod` for production), which generates the key and the certificate together. To sign under your own name, set the two variables to a certificate from a CA on the C2PA trust list and its key. See [Label AI-generated content](/docs/build/ai/provenance#the-signing-key).',
  },
  'bot-protection': {
    checks: 'The deployment checks for bots. It accepts proofs (`PROTECTION_PROOF_SECRET`), challenge answers (`PROTECTION_CHALLENGE_SECRET_KEY`) or both. Passes on a local deployment, as test mode, and on a cloud dev deployment, as development. Under `--prod`, warns in three cases:\n\n- Neither secret is set.\n- Production\'s env names cannot be read.\n- Production accepts only proofs, and nothing links the project to Vercel (no `.vercel/project.json`, no `VERCEL` in the env). Proofs are signed only on Vercel.',
    why: 'Without a bot check, a script can request sign-in codes and create accounts as fast as the rate limits allow. Each code is an email that counts toward your sending reputation. Off Vercel no proof is signed, so a deployment that accepts only proofs refuses everyone.',
    fix: 'On Vercel, set production\'s own `PROTECTION_PROOF_SECRET` in the app\'s env and on the deployment (`npx convex env set --prod PROTECTION_PROOF_SECRET`). Link the project with `vercel link`, so doctor sees it. Elsewhere, set `NUXT_PUBLIC_BACKEND_CHALLENGE_SITE_KEY` for the app and `PROTECTION_CHALLENGE_SECRET_KEY` on the deployment. See [Turn on bot protection](/docs/build/auth/sign-in/bots).',
  },
  'protection-proof': {
    checks: 'The app\'s server and the deployment hold the same `PROTECTION_PROOF_SECRET`, at least 32 characters long. When both hold one, doctor signs a proof for an empty sign-in code request and sends it to the site URL. The request sends no email and uses up no limit, and the secret never leaves this machine.\n\nPasses when the deployment accepts the proof and answers that the address is missing. Fails when it refuses the proof (`forbidden`, `bot_check`): the secrets differ, or that site URL is not the deployment\'s own `CONVEX_SITE_URL`. Warns on any other answer, because nothing checked the proof. A secret that is too short warns too.\n\nIf only the app holds a secret, doctor warns. If only the deployment holds one, it fails in development, or warns when a challenge is set up instead.\n\nUnder `--prod`, doctor reads the app\'s secret only from the process env (`vercel env pull`), never from `.env.local`. It warns when only one side\'s secret is visible, and when production\'s secret shares a key with the one in `.env.local`.',
    fails: 'the deployment refuses the proof signed here, or accepts proofs the dev server has no secret to sign and no challenge stands in',
    why: 'The deployment refuses every protected request without a valid proof. If the two secrets differ, everyone is refused. If only the app has one, anyone can skip the app and call the deployment\'s own URL.\n\nA proof names its deployment, so one from development never passes on production. Give production its own secret anyway, so a leaked `.env.local` does not expose it.',
    fix: 'In development, use one value in `.env.local` and on the dev deployment: `npx nuxt-backend env push --force PROTECTION_PROOF_SECRET`.\n\nFor production, generate a separate value with `openssl rand -base64 32`. Set it on the deployment (`npx convex env set --prod PROTECTION_PROOF_SECRET`) and in the app host\'s production env. Never push it from `.env.local`.',
  },
  'protection-challenge-keys': {
    checks: 'The challenge has both of its keys, or neither. The app shows the site key (`NUXT_PUBLIC_BACKEND_CHALLENGE_SITE_KEY`), and the deployment verifies answers with the secret key (`PROTECTION_CHALLENGE_SECRET_KEY`). Warns when only the site key is set. Fails when only the secret key is set, because every code request without a proof is refused. It warns instead when the deployment also accepts proofs.\n\nUnder `--prod`, doctor reads the app\'s keys only from the shell\'s env (`vercel env pull`). Fails when it finds the provider\'s test keys there. Warns when the deployment verifies answers but no site key is visible, because doctor cannot check it.',
    fails: 'the deployment asks for answers the app never gives (and no proof stands in)',
    prodFails: 'production runs on the provider\'s test keys',
    why: 'A widget whose answers nothing verifies protects nothing. A deployment that expects an answer the app never sends refuses everyone. The test keys give every caller the same answer.',
    fix: 'Create a widget in the provider\'s dashboard. Set its site key for the app and its secret key on the deployment (`npx nuxt-backend env push`). Or remove both keys.',
  },
  'waitlist-bot-check': {
    checks: 'The waitlist\'s join form is checked for bots. Checked under `--prod` only, for an app with a waitlist (`defineBackend({ access: { waitlist } })`). Each join goes through `verifyHuman`. Warns when the deployment holds neither `PROTECTION_PROOF_SECRET` nor `PROTECTION_CHALLENGE_SECRET_KEY`, because `verifyHuman` then lets everyone in. In development, `verifyHuman` answers human and says so.',
    prodOnly: true,
    why: 'Each join asks for a sign-in code. An unchecked form lets anyone send mail to any address, and fill the list with addresses nobody owns.',
    fix: 'On Vercel, set production\'s own `PROTECTION_PROOF_SECRET` in the app\'s env and on the deployment. Elsewhere, set the challenge\'s site key for the app and its secret key on the deployment. See [Block bots](/docs/build/auth/sign-in/bots).',
  },
  'contact-bot-check': {
    checks: 'The contact form works on production. Checked under `--prod` only, for an app that turns the form on (`defineBackend({ email: { contact } })`). Each message goes through `verifyHuman`. Warns when the deployment holds neither `PROTECTION_PROOF_SECRET` nor `PROTECTION_CHALLENGE_SECRET_KEY`, because production then refuses the form. In development, `verifyHuman` answers human and says so.',
    prodOnly: true,
    why: 'Anyone could fill your team\'s inbox through an unchecked public form. Production therefore refuses the form until the bot check is set up.',
    fix: 'On Vercel, set production\'s own `PROTECTION_PROOF_SECRET` in the app\'s env and on the deployment. Elsewhere, set the challenge\'s site key for the app and its secret key on the deployment. See [Block bots](/docs/build/auth/sign-in/bots).',
  },
  'protection-guest-jobs': {
    checks: 'Whether a job queue open to signed-out visitors (`guest` on `backend.ai.defineQueue` or a kind) has `PROTECTION_PROOF_SECRET` on the deployment. No finding when no visitor may start a job.',
    why: 'A guest job needs a proof that names its visitor. `PROTECTION_PROOF_SECRET` signs that proof, like the visitor cookie. Without it, every guest job is refused.',
    fix: 'Add `PROTECTION_PROOF_SECRET` to `.env.local` and run `npx nuxt-backend env push`. The Nuxt server needs the same value. Production needs its own secret, set by hand on the deployment and on the app\'s host ([Let guests generate](/docs/build/ai/jobs/priority#guests)).',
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
    checks: 'Every required consent has a `url`. Checked under `--prod` only. Doctor reads `defineBackend({ account: { consents } })` from the source of `backend/backend.ts`, so it skips `consents` that is not an object literal in the call. Warns when a required consent has no `url`.',
    prodOnly: true,
    why: 'The agreement line on the sign-up form links each consent to its `url`. So does the prompt that asks again after a change. Without a `url`, the link goes nowhere, and people cannot read what they agree to.',
    fix: 'Set the consent\'s `url` to the page of the document, such as `/terms` ([Record consents](/docs/build/auth/accounts/consents#declare-your-consents)).',
  },
  'site-url-origin': {
    checks: 'Production\'s `SITE_URL` is a public `https` origin. Doctor reads it with `convex env get --prod SITE_URL` and prints it, because it is no secret. Passes for an `https` origin. Fails for a local one (`localhost`, a `.localhost` name, a loopback address), a plain `http` one, or a value that is not a URL.\n\nThe live probes below check the site at that `https` origin. They never run over plain HTTP, so only this finding reports it. No finding when `SITE_URL` is not set: `deployment-site-url` fails then.',
    prodFails: 'it is a local origin, plain HTTP, or not a URL',
    prodOnly: true,
    why: 'Auth trusts it as the one browser origin, and every emailed link starts with it. With the dev default, links point at the developer\'s machine. Over plain HTTP, browsers block passkeys and secure cookies.',
    fix: 'Set the app\'s public origin on production: `npx convex env set --prod SITE_URL https://app.example.com`.',
  },
  'site-gated-page': {
    checks: 'A page behind the sign-in gate sends an anonymous visitor to sign in. Doctor requests `backend.pages.settings` (`/settings` by default) on production\'s site. Passes on a redirect to the sign-in page (`backend.pages.login`). Warns on any other `200`, a redirect elsewhere, a `404` or no answer.\n\nFails on a `200` with a header that shows it came from a cache:\n\n- `x-vercel-cache` with `HIT`, `STALE` or `PRERENDER`\n- `cf-cache-status: HIT`\n- `x-nitro-prerender`\n- an `age` above zero',
    prodFails: 'the page is served to an anonymous visitor from a cache',
    prodOnly: true,
    why: 'A private page that is rendered once and cached is served to everyone, with the data of the person it was rendered for. A page rendered only in the browser sends its shell before the gate runs.',
    fix: 'Remove the `swr`, `isr`, `cache` or `prerender` route rule that matches the page. The module exempts private pages only at their exact paths. Keep server rendering on for the page.',
  },
  'site-auth-proxy': {
    checks: 'The sign-in proxy on production\'s site reaches the deployment. Doctor makes an anonymous `GET <pages.auth>/ok` (`/api/auth/ok` by default), which is Better Auth\'s own health check. Passes on `{ ok: true }`. Fails on a `5xx`. Warns on a `404`, another answer or none.',
    prodFails: 'the proxy answers `5xx`: it cannot reach the deployment',
    prodOnly: true,
    why: 'The proxy forwards to the origin of the HTTP routes, which the build derives from the backend URL it knows. If `NUXT_PUBLIC_BACKEND_URL` is set only at run time, the build knows none and leaves that origin empty. Every sign-in request then fails.',
    fix: 'Set `NUXT_PUBLIC_BACKEND_URL` where the app builds. Or set `NUXT_PUBLIC_BACKEND_SITE_URL` on the app\'s host to the deployment\'s `https://<name>.convex.site` URL. Then redeploy ([Deploy to Vercel](/docs/ship/deploy/vercel#keys-and-environment)).',
  },
  'account-deletions': {
    checks: 'No account is still there more than a day past its deletion date. Warns when one or more is. Doctor counts them on the deployment (`convex run --component backend --inline-query`), which returns the number and no account.\n\nA deletion is postponed while the account is the only owner of a workspace that others belong to. It has a new date and is not counted. No finding when the deployment cannot be read.',
    why: 'The call that erases an account is scheduled when someone asks for the deletion. If that call is lost, the account and its data stay, though its owner was told they would go.',
    fix: 'Run `npx nuxt-backend doctor --fix`, which asks you to confirm, or `npx nuxt-backend upgrade` (`--prod --yes` for production). Both schedule the deletions again. An account past its date is erased at once, for good. A cancelled deletion stays cancelled.',
  },
  'admin-bootstrap': {
    checks: 'An account on the deployment holds the `admin` role. Doctor reads the auth tables of the `backend` component with `convex run --component backend --inline-query`, which answers `true` or `false` and reads no address. Passes when an account\'s roles include `admin`, as in `admin,support`. Warns when none does.\n\nOnly the `admin` role counts. If your administrators hold only a role of your own, give them `admin` as well. No finding when the deployment cannot be read, or when none of its first 8,000 accounts is an administrator and it holds more.',
    why: 'Until an account holds the role, nobody can open the admin console at `/admin`. Nor can anyone ban an account, sign out its devices or act as it to help.',
    fix: 'Sign in once with your address, then run `npx nuxt-backend doctor --fix` at a terminal and enter it. The package\'s `setUserRole` makes that account an administrator and records the change on the activity trail.\n\nWithout a terminal, run `npx convex run backend:setUserRole \'{"email":"you@example.com","role":"admin"}\'`. See [Run the admin console](/docs/build/auth/admin).',
  },
  'deployment-email-dev-inbox': {
    checks: '`EMAIL_DEV_INBOX` is set only where the dev inbox may be read from a page. Passes when it is set outside production. Warns when it is set on a deployment whose `BACKEND_ENVIRONMENT` is `production`. Under `--prod`, warns on any production that is not a deliberate `sandbox`.\n\nWhen it is not set, `getSandboxInbox` returns nothing, and there is usually no finding. The exception, under `--prod`, is a deliberate `sandbox` whose `backend/backend.ts` re-exports `nuxt-backend/api`, and `getSandboxInbox` with it. That warns, because the demo publishes an inbox that returns nothing.',
    why: 'Pages read the dev inbox only if you turn that on, and never on production. If the variable stays set there, it says the inbox is published when it is not.',
    fix: 'On production, remove it: `npx convex env remove --prod EMAIL_DEV_INBOX`. `npx nuxt-backend dev` sets it on dev deployments, and `npx nuxt-backend deploy --sandbox` on a sandbox. Set it by hand on a preview that publishes the inbox. Administrators use a passkey there ([Become the administrator of a preview](/docs/ship/deploy/previews#become-the-administrator-of-a-preview)).',
  },
  'email-sender-domain': {
    checks: 'The domain of production\'s `EMAIL_FROM` is verified at the email provider, with sending on. The deployment asks the provider with its own `EMAIL_API_KEY`. Doctor runs `posture:email` with production\'s admin key, and gets back only derived facts. Passes when the domain is verified.\n\nWarns when the result is incomplete or unknown:\n\n- The domain is partly verified, or the provider no longer finds one of its records (`temporary_failure`).\n- The key may only send, or the provider does not answer.\n- The deployment does not report. It runs a release before `posture:email`, or the Convex CLI cannot reach production or times out.\n\nFails when production cannot send:\n\n- The domain is not verified, not in the account the key belongs to, or has sending off.\n- The provider refuses the key, because it was deleted, deactivated or suspended.\n- `EMAIL_FROM` holds no address.\n\nNo finding without `EMAIL_FROM` or `EMAIL_API_KEY`, because their own `deployment-*` findings report that.',
    prodFails: 'the domain, the key or `EMAIL_FROM` keeps production from sending',
    prodOnly: true,
    why: 'The provider refuses mail from a domain its account has not verified. On launch day, every sign-in code would be refused.',
    fix: 'Add the domain in the email provider\'s dashboard, publish the DNS records it lists and wait for it to verify. Or set `EMAIL_FROM` to an address on a verified domain. See [Get email into inboxes](/docs/build/email/delivery#get-email-into-inboxes). If the provider refuses the key, create a new one and set it: `npx convex env set --prod EMAIL_API_KEY`.',
  },
  'email-reputation': {
    checks: 'Production\'s bounce and complaint rates stay below the email provider\'s limits. The provider counts the last 7 days, and doctor reads them with a full-access key. The bounce rate is bounced over sent, with a limit of 4%. The complaint rate is marked as spam over delivered, with a limit of 0.08%.\n\nPasses when both rates are under half their limit, or when nothing was sent that week. Warns from half the limit. At the limit or above, it fails once 100 or more were sent. With fewer sends it only warns, because one bounce moves the rate too far.',
    prodFails: 'a rate is at or above the provider\'s limit, on 100 sends or more',
    prodOnly: true,
    why: 'At either limit, the provider may pause the account\'s sending until the rate falls. Sign-in codes stop with everything else.',
    fix: 'Find the cause in the email provider\'s dashboard. It may be addresses that no longer exist, or sign-ups by bots ([Turn on bot protection](/docs/build/auth/sign-in/bots)). Then send less until the rates fall.',
  },
  'email-key-permission': {
    checks: 'The deployment\'s `EMAIL_API_KEY` has full access. The deployment\'s own email sync reads this in a dry run (`backend:syncEmail`). Passes for a full-access key. Warns for a key that may only send. No finding without a key.',
    why: 'Topics, contacts, segments and the webhook need a full-access key. With a sending key, nobody\'s choices reach the provider, and `email sync` can create nothing.',
    fix: 'Create a full-access key at the email provider, put it in .env.local and run `npx nuxt-backend env push --force`.',
  },
  'email-topics': {
    checks: 'Every topic in `defineBackend({ email: { topics } })` exists at the email provider, with the same name, description and default subscription. Checked only when topics are declared.',
    why: 'A topic missing at the provider has no id on the deployment. A person\'s choice then stays on the deployment and never reaches the provider\'s contact, so a broadcast to the topic misses them.',
    fix: 'Run `npx nuxt-backend email sync`, or `doctor --fix`. The provider cannot change a topic\'s default subscription once it exists. If the default differs, rename the topic to create a new one.',
  },
  'email-flows': {
    checks: 'Every lifecycle flow turned on in `defineBackend({ email: { lifecycle } })` runs on the deployment as your code declares it. Its template and its automation exist at the email provider. Checked only when flows are declared.',
    why: 'The deployment runs flows from the settings the last `email sync` saved, so a flow that is not synced starts nothing. An email whose automation is missing at the provider is never sent.',
    fix: 'Run `npx nuxt-backend email sync`, or `doctor --fix`. A template that exists at the provider is left as it is, so edits made in its editor stay.',
  },
  'email-webhook-events': {
    checks: 'The email provider has a webhook at the deployment\'s `/email/events` that sends every event the package reads. Those are delivery status, `email.clicked`, `contact.topics.updated` and `suppression.*`.',
    why: 'Without `contact.topics.updated`, a choice made on the provider\'s own page never reaches the deployment. A send under a topic would still go to a person who left it. Without `email.clicked`, the sunset rule sees no clicks.',
    fix: 'Run `npx nuxt-backend email sync`, or `doctor --fix`: it adds the events, or creates the webhook and stores its secret as `EMAIL_WEBHOOK_SECRET`.',
  },
  'email-webhook-enabled': {
    checks: 'The email provider still delivers to the deployment\'s webhook. The deployment\'s own email sync reads this in a dry run. Resend turns off a webhook whose deliveries keep failing.',
    why: 'A webhook that is off receives nothing. Bounces, complaints and topic changes never reach the deployment. A send may then go to an address that bounced, or to a person who left the topic.',
    fix: 'First fix what made the deliveries fail: `email-webhook-route` says whether the route answers. Then run `npx nuxt-backend doctor --fix`. Once the route answers the probe, it turns the webhook back on after you confirm. You can then [replay](/docs/ship/security/webhooks#replay-a-delivery) what was held back.',
  },
  'email-region': {
    checks: '`EMAIL_REGION` matches the region the email provider sends your mail from, for the domain of `EMAIL_FROM`. The deployment\'s own `email sync` reads that region in a dry run. Warns on a mismatch, and names the region to set. Passes when it is not set and the region is known, and says so. No finding while the domain\'s region is unknown.',
    why: 'The provider sets the region for each domain. The privacy pages and the data map show `EMAIL_REGION`, so a stale value tells people the wrong region for their mail.',
    fix: 'Set `EMAIL_REGION` to the region the finding names in `.env.local` and run `npx nuxt-backend env push` (`--prod` for production).',
  },
  'email-postal-address': {
    checks: 'The brand has a postal address when topics are declared. Checked under `--prod` only. The address is `backend.brand.address` in `app.config`, or `defineBackend({ brand: { address } })`.',
    prodOnly: true,
    why: 'CAN-SPAM asks every commercial email for the sender\'s valid postal address, and every email under a topic carries it in its footer.',
    fix: 'Set `backend.brand.address` in `app.config` (or `brand.address` of `defineBackend`) to a real, current postal address.',
  },
  'email-marketing-from': {
    checks: '`EMAIL_MARKETING_FROM` is set when topics are declared. Checked under `--prod` only.',
    prodOnly: true,
    why: 'Without it, marketing mail goes from `EMAIL_FROM`. A spam complaint about a newsletter then counts against the address that sends sign-in codes.',
    fix: 'Set `EMAIL_MARKETING_FROM` to an address on a subdomain of its own, and run `npx nuxt-backend env push --prod --yes`.',
  },
  'email-quota': {
    checks: 'Production\'s email account has no daily sending quota. Doctor reads the used quota from the email provider\'s response headers. Warns on a daily quota, which the free plan has, with the number sent today and this month. Passes when there is only a monthly quota. No finding when no header reports one.',
    prodOnly: true,
    why: 'Once a daily quota is reached, every send stops until midnight UTC, sign-in codes included. Sign-ups on a launch day can reach it by noon.',
    fix: 'Move the account to a paid plan before launch. Its quota is monthly only.',
  },
  'billing-adapter-ids': {
    checks: 'Everything you sell has the provider\'s id in `billing.generated.ts`: each price of a paid plan still sold (`pro`, `pro:year`) and each pack. Doctor reads the ids of the provider `BILLING_PROVIDER` names, for the environment billed (`sandbox`, or `production` under `--prod`). Each id must have that provider\'s shape:\n\n- Polar: a product id, which is a UUID\n- Stripe: a price id (`price_…`)\n- Dodo: a product id (`pdt_…`)\n- Creem: a product id (`prod_…`)\n\nOn Stripe, Dodo and Creem, a missing id warns in development. The checks of Polar\'s organization, webhook endpoint and customers do not run there. On Polar, this finding checks only the shape, and the organization\'s checks cover the rest.',
    fails: 'an id has another shape than the provider\'s',
    prelaunch: true,
    why: 'A catalog key with no id is not for sale. On Stripe, a product id (`prod_…`) in place of a price id makes every checkout of it fail.',
    fix: 'Run `npx nuxt-backend billing sync` (with `--prod` for production). It creates or updates each product at the provider and writes its id to `billing.generated.ts` ([Stripe, Dodo and Creem](/docs/build/billing/providers)).',
  },
  'billing-adapter-token': {
    checks: 'On Stripe and Creem, the `BILLING_ACCESS_TOKEN` visible here belongs to the environment billed. The sandbox takes a test key, and production a live one. On Stripe, it must also be a secret or restricted key (`sk_…`, `rk_…`).\n\nUnder `--prod`, doctor reads the key from the shell, for the environment production bills in. It never reads production\'s own key. No finding when the key fits, without a token, or on Dodo, whose keys do not show their environment.',
    fails: 'the key is another environment\'s, or not a Stripe key',
    why: 'A deployment refuses to bill with a key of the other mode. A live key in development would charge real cards, and a test key in production would accept test cards.',
    fix: 'Put the test-mode key in `.env.local` and run `npx nuxt-backend env push --force BILLING_ACCESS_TOKEN`. Set the live one with `npx convex env set --prod BILLING_ACCESS_TOKEN`.',
  },
  'billing-adapter-promotions': {
    checks: 'The provider can apply every promotion (`discounts`) still running in your catalog. Warns on Dodo and Creem, which take no promotion from the catalog, and on Stripe before `billing sync` has created them. A checkout that names one is refused, and the pricing page offers none. No finding without a promotion.',
    why: 'A promotion the app advertises would be refused at checkout.',
    fix: 'On Stripe, run `npx nuxt-backend billing sync`. On Dodo and Creem, create the codes in the provider\'s dashboard: a checkout takes one as `discountCode`.',
  },
  'billing-adapter-usage': {
    checks: 'On Stripe, Dodo or Creem, a plan still sold prices usage past its credits (`usage`). Only Polar bills that. No finding without one.',
    why: 'On these providers, nothing bills usage past the balance. A spend with `allowOverage` takes the balance below zero, and nobody pays for it.\n\nThe package\'s own AI work can do the same, whatever your spends ask for, because the work is already done. It happens with the charge an AI job owes, even one given up, when an admin retries it. It also happens when a stream or chat reply settles after its reservation was released on timeout. Each goes past the balance by at most its own price, but several add up.',
    fix: 'Sell more credits as packs, and spend without `allowOverage`. A spend of your own past the balance is then refused (`insufficient_credits`). AI work that is already done still settles past it, so keep the price of each job and reply small compared with what a plan grants. Or bill on Polar, which bills that overage too.',
  },
  'billing-catalog-production': {
    checks: 'Everything in `billing.catalog.ts` has its production id in `billing.generated.ts`, which `billing sync --prod` writes. That covers each price of a plan still sold (`pro`, `pro:year`), each pack, each meter and each promotion. Retired plans and promotions are left out.\n\nFails on a missing id once production bills in the provider\'s production environment and billing is launched. Warns while production bills in the sandbox, on purpose or by default, and before billing launches ([`billing-launch`](#billing-launch)). No finding without a catalog, or when the id map does not load.',
    prodFails: 'production bills in the production environment, its billing is launched, and an id is missing',
    prodOnly: true,
    why: 'The backend finds a product by its catalog key among the production ids. Without its id, a product cannot be checked out, and a meter records no spend.',
    fix: 'Run `npx nuxt-backend billing sync --prod --yes`, then commit the `billing.generated.ts` it writes.',
  },
  'billing-launch': {
    checks: 'Billing sells on production. This applies when production bills in the provider\'s production environment (`BACKEND_ENVIRONMENT=production`), and follows the same rule as the deployment. Passes once production holds `BILLING_ACCESS_TOKEN` and `billing.generated.ts` has production products. Warns until then, naming what is missing and the steps that launch billing.\n\nBefore launch, `doctor --prod` reports billing as missing, not failing, and these findings warn instead of failing:\n\n- [`billing-access`](#billing-access) and [`deployment-billing-access-token`](#deployment-billing-access-token)\n- [`billing-webhook-secret`](#billing-webhook-secret) and [`deployment-billing-webhook-secret`](#deployment-billing-webhook-secret)\n- [`billing-webhook-route`](#billing-webhook-route), when the route refuses because its secret is not set\n- [`billing-catalog-production`](#billing-catalog-production) and [`billing-adapter-ids`](#billing-adapter-ids)\n\nNo finding while production bills in the sandbox, where billing is always launched, or for an app with no billing catalog.',
    prodOnly: true,
    why: 'Production can open before its billing does, while the provider reviews your organization. Until then the pricing page reads "Plans open soon", and every sale is refused (`unavailable`, reason `not_launched`). That is by design, not a broken setup ([Before billing launches](/docs/build/billing/setup#before-billing-launches)).',
    fix: 'Follow the steps in [Go live](/docs/build/billing/setup#go-live):\n\n1. Set the live token on production.\n2. Run `npx nuxt-backend billing sync --prod --yes` with production\'s deploy key.\n3. Commit and deploy the `billing.generated.ts` it writes.\n4. Start everyone who joined meanwhile on the free plan: `npx convex run --prod backend:startFreePlan \'{}\'`.',
  },
  'site-https': {
    checks: 'Production\'s site answers over HTTPS at the origin `SITE_URL` names. Doctor makes an anonymous request to its root and follows redirects. Passes when that origin answers and sends `Strict-Transport-Security` (HSTS) for a day or more. Fails on a redirect to plain HTTP. Warns on a redirect to another origin, a `5xx`, or HSTS that is missing or shorter than a day.\n\nWhen the site was not probed at all, there is one warning and no other probe runs. It appears on the first of these findings the run checks: this one, `site-gated-page` or `monitoring-health`. That happens in two cases:\n\n- The site does not answer.\n- `SITE_URL` names no public `https` origin, and the run leaves out the auth capability, whose `site-url-origin` would report it.',
    prodFails: 'the root redirects to plain HTTP',
    prodOnly: true,
    why: 'Without HTTPS, sessions and sign-in codes cross the network unencrypted. Without HSTS, a browser may try plain HTTP first. On another origin, the browser keeps sessions and passkeys for an origin that auth does not trust.',
    fix: 'Serve the app over HTTPS at the origin `SITE_URL` names. Keep the security headers on: nuxt-security, which the module registers, sends HSTS for 180 days.',
  },
  'site-csp': {
    checks: 'The site\'s `Content-Security-Policy` lets the browser reach your deployment. Doctor reads the header of the root page. It looks in `connect-src`, or in `default-src` without one, for `https://<slug>.convex.cloud` and its WebSocket address, `wss://<slug>.convex.cloud`. It matches sources as browsers do: an exact origin, a `*.` host, a scheme or `*`.\n\nWhen the app and the host or a proxy each send the header, browsers enforce both policies, so both must allow the deployment. Fails when a policy blocks it. Warns when there is no policy. Warns too when only the `https` source allows the WebSocket, because some older engines then refuse to connect.\n\nWhen the page names no deployment URL, as with a custom domain for the deployment, the policy is not judged, and `site-backend-url` warns.',
    prodFails: 'the policy blocks the deployment or its WebSocket',
    prodOnly: true,
    why: 'A policy that blocks the deployment blocks every query, mutation and realtime update in the browser. Without a policy, an injected script may send data anywhere.',
    fix: 'Add the deployment\'s `https://` and `wss://` origins to the policy that blocks them ([Security](/docs/ship/security)). The module already adds the deployment from the page\'s runtime config to `connect-src`, in the `/**` rule of the security headers. The gap therefore comes from somewhere else:\n\n- a policy that the app host or a proxy adds\n- a route rule more specific than `/**` that sets its own `connect-src`\n- a policy set elsewhere, with the module\'s own turned off (`contentSecurityPolicy: false`)',
  },
  'site-backend-url': {
    checks: 'The site talks to production\'s deployment. Doctor compares the deployment URL in the root page\'s inlined runtime config with the one `convex function-spec --prod` reports. Fails when the page names another deployment, such as dev\'s after a build with `.env.local`. Warns when it names none, as with a custom domain for the deployment.',
    prodFails: 'the page talks to another deployment',
    prodOnly: true,
    why: 'An app built against dev shows production\'s visitors dev\'s data and signs them in there. None of them is billed.',
    fix: 'Build the app against production, then redeploy it ([Deployment](/docs/ship/deploy)). Either set `NUXT_PUBLIC_BACKEND_URL` in the app host\'s production env to production\'s deployment, or build with `npx nuxt-backend deploy --build`.',
  },
  'agent-docs': {
    checks: 'Production serves its docs for agents at `/llms.txt`. An app serves them when it configures nuxt-llms, as Docus does, or lists it as a module. Passes for a text document that starts with a heading. Warns on anything else. No finding for an app that neither declares nor serves the file.',
    prodOnly: true,
    why: 'Coding agents read `/llms.txt` to learn the app\'s docs. If you declare it and it is missing, they find nothing.',
    fix: 'Check the `llms` options in nuxt.config, and that the build ran its module.',
  },
  'convex-codegen': {
    checks: '`<functions dir>/_generated` exists, and git doesn\'t ignore it.',
    why: 'Without codegen, the app has no typed API and the platform features no-op. A host builds from what you commit, so a folder left out of git stops the app\'s build there.',
    fix: 'Run `npx convex dev` (or `npx nuxt-backend dev`), take the folder out of `.gitignore` and commit it.',
  },
  'backend-file': {
    checks: '`<functions dir>/backend.ts` exists, calls `defineBackend`, and exports the packaged functions: `export * from \'nuxt-backend/api\'`, or a list of them. Doctor reads the source without running it. No finding before there is a functions directory, or in Convex Auth mode.',
    fails: 'the file is missing, calls no `defineBackend`, or exports no packaged function',
    why: 'Without the call, every packaged function refuses with `unavailable`. Without the export, the deployment has none of them.',
    fix: 'Run `npx nuxt-backend init` for a missing file.',
  },
  'config-file': {
    checks: '`<functions dir>/config.generated.ts` matches your Nuxt config. It holds the paths `nuxt.config` declares (`backend.pages`, `auth` included). It also holds the brand and labels `app.config` sets (`backend.brand`, `backend.labels`). Warns when the file is missing or out of date. No finding before there is a functions directory, in Convex Auth mode, or when `nuxt.config` cannot be loaded.',
    why: 'The backend never reads `nuxt.config` or `app.config`. Instead, `backend.ts` and `auth.config.ts` pass this file\'s `config` to the package. If it is missing or old, the auth routes and the links in emails point at paths the app does not serve. Emails may also show another app name than the pages.',
    fix: 'Run `npx nuxt-backend doctor --fix`, then commit the file and push the functions. Any `nuxt prepare`, `dev` or `build` writes the file too.',
  },
  'managed-files': {
    checks: 'The three managed files, `convex.config.ts`, `auth.config.ts` and `http.ts`, hold this version\'s text. For `http.ts`, that includes an import of each file in the functions directory that defines an `ai.stream`. A managed file opens with `// nuxt-backend: managed <hash>`, the hash of the text the package wrote. White space, quotes, semicolons and trailing commas don\'t change the hash.\n\nPasses when each file is current, or has no marker line, which makes it your own. Warns in three cases:\n\n- The file is missing.\n- The file is stale: it still matches its hash, but this version writes another text for your app.\n- The file was edited by hand: its text no longer matches its hash.\n\nNo finding before there is a functions directory, or in Convex Auth mode.',
    why: 'When a version changes a managed file, the CLI rewrites it, which adds that version\'s new mounts and routes. The CLI never rewrites an edited file, so that file misses every later change.',
    fix: 'For a missing or stale file, run `npx nuxt-backend doctor --fix`. `dev`, `deploy` and `upgrade` write it too. To keep an edited file as your own, delete its marker line. To get the package\'s text back, delete the file and run `npx nuxt-backend doctor --fix`.',
  },
  'stream-imports': {
    checks: 'Your own `http.ts` loads every file that defines an `ai.stream`, itself or through the files it imports. Reported only when your app defines a stream and `http.ts` is your own or edited by hand. The managed `http.ts` imports those files by itself. Warns for each file it misses, with the import to add.',
    why: '`/ai/stream` knows only the streams in files that `http.ts` loads. For any other, it answers "Unknown stream handler", and the reserved credits go back unused.',
    fix: 'Add the import the finding names to `http.ts`, such as `import \'./script\'`. It needs no imported name, because loading the file is enough. See [Stream a response](/docs/build/ai/streaming).',
  },
  'api-lock': {
    checks: '`<functions dir>/api.lock.json` lists the public functions the installed package deploys through `backend.ts`. With `export *`, that is every one, and otherwise only the ones you list. Each entry has the function\'s name, its kind and a hash of its `args` and `returns` validators. Doctor compares them with the package\'s own list.',
    fails: 'the lock is missing or unreadable, or a public function was added, removed or changed since it was written',
    otherwise: 'passes',
    why: 'With `export *`, a function becomes public as soon as a version adds it. The lock shows that as a diff in a pull request, and doctor fails a version bump nobody reviewed.',
    fix: 'If the lock is missing, run `npx nuxt-backend doctor --fix`. If it is stale, review the difference, then run `npx nuxt-backend upgrade`, which rewrites the lock and prints each change. Commit the lock. `doctor --fix` never overwrites an existing one.',
  },
  'api-overrides': {
    checks: '`backend.ts` replaces no packaged function by accident. An export of your own with a packaged function\'s name wins over `export *`.\n\n- **An internal packaged function** fails. Some of them the package schedules by name, such as `startFreePlan` and `runDelivery`.\n- **A public one** warns until `api.lock.json` lists it under `overrides`.\n- **A name that two `export *` lines share** fails. It is no clash when `backend.ts` exports that name from `nuxt-backend/api` by name, because that wins over every star.\n\n[`api-exports`](#api-exports) reports what this check cannot read.',
    fails: 'an internal packaged function is overridden, or two whole re-exports share a name',
    prodFails: 'a public packaged function is replaced and `overrides` does not list it',
    why: 'The package and its CLI call their own internal functions, and would run yours instead. Replacing a public function changes the result for every page that calls it. When two `export *` lines share a name, Convex deploys it from neither, and only the type checker says so.',
    fix: 'Rename the function, or export it by name rather than through `export *`. To keep a public function you replaced, add its name to `overrides` in `api.lock.json`.',
  },
  'api-exports': {
    checks: 'Doctor could check every export of `backend.ts` for [`api-overrides`](#api-overrides). Warns, naming the line or the entry, in two cases:\n\n- Doctor cannot read the module of an `export * from`, such as one from another package.\n- `api.lock.json` lists a name under `overrides` that `backend.ts` no longer replaces.',
    why: 'A module doctor cannot read may export a packaged function\'s name and replace it unnoticed. A stale `overrides` entry would hide a later replacement of that function.',
    fix: 'Re-export from a relative file, or export the module\'s functions by name, so doctor can read them. Delete a stale entry from `overrides`.',
  },

  'dev-script': {
    checks: 'Reported only when `scripts.dev` is `convex dev --start "nuxt dev"`, which never starts Nuxt on a new deployment.',
    why: 'Convex starts the command only after a successful push. A new deployment lacks the env that push needs.',
    fix: '`doctor --fix` points it at `nuxt-backend dev`.',
  },
  'convex-config': {
    checks: '`convex.config.ts` mounts every component your app needs. The list comes from the managed `convex.config.ts` of the installed version. It also includes an optional component once a backend file imports it directly: the action cache, an aggregate, migrations, or `Crons` from `@convex-dev/crons`.\n\nIf the `backend` mount forwards its own `env` object, it must forward every name the component declares, `MONITORING_DSN` among them. A mount counts anywhere in the file, inside a branch too. To leave a component out on purpose, mark it `// nuxt-backend-unmounted: <name>`.\n\nEach mounted component must be the release this package calls, `@convex-dev/workpool` 0.5 for one. An install over an old `node_modules` can leave an older copy where Convex looks.\n\nFails when a backend file already needs a missing component. It needs one through `components.<name>`, a `defineBackend` option that reads it, or a direct import of an optional one. Warns on any other gap, and when the file does not parse.',
    fails: 'a backend file already needs a missing component',
    why: 'A project created by an earlier release lacks the components later ones added, and the features that need them stay off. If your code needs a component that nothing mounts, the push fails.',
    fix: 'Run `npx nuxt-backend doctor --fix`. It adds each missing import, `app.use(…)` and forwarded name, in the order the managed file and the component list them. It keeps a BOM, CRLF line ends and comments, and parses the result again before writing it.\n\nIt mounts only on a top-level `defineApp()` variable. It changes nothing, and says why, in these cases:\n\n- The file does not parse.\n- The app is built in a function.\n- An import cannot be matched to a mount.\n- A name from the managed file is mounted from another file.\n- The package of an optional mount is not installed.',
  },
  'function-contract': {
    checks: 'Every public function `api.lock.json` lists exists in `npx convex function-spec` as `backend:<name>`.',
    fails: 'any is missing',
    why: 'A composable whose function is missing reads `undefined`, without an error.',
    fix: 'Push the backend with `npx nuxt-backend dev`, or `deploy` for production, because the deployment runs another version. Keep `export * from \'nuxt-backend/api\'` in `backend.ts` ([Project files](/docs/reference/configuration/project-files)).',
  },
  'deployment-push-public-key': {
    checks: '`PUSH_PUBLIC_KEY` is set on the deployment: the public half of the web push key pair.',
    why: 'Without it, the in-app inbox and email notifications work, but web push does not. `usePushSubscription` reports it as unsupported, and no push goes out.',
    fix: 'Run `npx nuxt-backend env push` (`--prod` for production), or `doctor --fix`. When the deployment has no key pair, it generates one. It keeps the dev deployment\'s pair in `.env.local`, and gives production its own. See [Send web push notifications](/docs/build/email/notifications/web-push#create-the-keys).',
  },
  'deployment-push-private-key': {
    checks: '`PUSH_PRIVATE_KEY` is set on the deployment. It is the private half of the web push key pair.',
    why: 'It signs every push, and stays on the deployment. Without it, web push is off, as it is without the public key.',
    fix: 'Run `npx nuxt-backend env push` (`--prod` for production). Never replace a pair the deployment already has, because browsers tie their subscriptions to its public key.',
  },
  'installable': {
    checks: 'People can install your app. The module serves `/manifest.webmanifest` when `public/icon-192.png` and `public/icon-512.png` exist and app.config names the brand (`backend.brand.name`). Warns when an icon or the brand name is missing but at least one icon exists. With no icon, it passes and says what is missing. No finding for an app with its own manifest: a PWA module, or a manifest in `public/`.',
    why: 'iPhone and iPad allow web push only for an app added to the Home Screen. A browser offers to install an app only when it has a manifest with its icons.',
    fix: 'Add two square PNG icons with a solid background to `public/`, and set `backend.brand.name` in app.config. See [Make the app installable](/docs/build/email/notifications/web-push#make-the-app-installable).',
  },
  'deployment-monitoring-dsn': {
    checks: '`MONITORING_DSN` is set on the deployment. Passes when it is not set on a dev deployment, because the dev server\'s local error log takes its place.',
    why: 'Without it, the backend reports nothing. Nobody sees the errors in its actions or its cron check-ins.',
    fix: 'Add the DSN to `.env.local` and push it: `npx nuxt-backend env push --prod --yes`, or `doctor --fix` on a dev deployment.',
  },
  'monitoring-app': {
    checks: 'The app can report errors. It needs a DSN (`MONITORING_DSN`, or the `NEXT_PUBLIC_SENTRY_DSN` that Sentry\'s Vercel integration sets) and `@sentry/nuxt`, which the module sets up. Warns when a DSN is visible and the SDK is missing or older than 11.10, the first version with the managed tunnel.\n\nWithout a DSN, it passes in dev. Under `--prod` it warns, unless the app deploys to Vercel and its env cannot be read here.',
    why: 'Without a DSN or without the SDK, the browser and the Nuxt server report nothing. An SDK before 11.10 sends reports from the browser straight to Sentry, and ad blockers drop them.',
    fix: 'Install the SDK with `npm install @sentry/nuxt@^11.10.0`, and set the DSN where the app runs. The module sets it up at the next build ([Monitoring](/docs/operate/monitoring)).',
  },
  'monitoring-source-maps': {
    checks: 'A Vercel build can upload its source maps. It needs `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT`, which Sentry\'s Vercel integration sets. Warns when one is not visible here. Reported only for an app that has a DSN and the SDK and deploys to Vercel: a Vercel build, or a project linked with `vercel link`.',
    why: 'Without them, a build uploads no source maps and names no release, so stack traces stay minified.',
    fix: 'Install Sentry\'s Vercel integration. To check the names here, bring them in with `vercel env pull .env.local`.',
  },
  'monitoring-health': {
    checks: 'Production\'s health endpoint (`/api/backend/health`) answers an anonymous request with its public shape only. That shape is `{ status, capabilities }`, with every capability in a known state and no `detail`. Passes when the status is `ok` or `degraded`, and warns when it is `failing`. Fails when the answer includes the detail. Warns on a `404`, another shape or no answer.',
    prodFails: 'it shows the capabilities\' detail to an anonymous caller',
    prodOnly: true,
    why: 'Uptime checks read the public shape. The detail lists env names and findings, which only administrators should see.',
    fix: 'Production shows the detail to everyone only when its `BACKEND_ENVIRONMENT` is `development`. Set it to `production` with `npx nuxt-backend env push --prod --yes --force BACKEND_ENVIRONMENT`. Without `--force`, `env push` leaves a value that is already set.',
  },
  'monitoring-uptime': {
    notChecked: true,
    checks: 'A reminder to have an uptime monitor ask production\'s health endpoint. Doctor reads no monitoring account, so it cannot check this. It passes, says it was not checked, and tells you where to set a monitor up. Reported only once the endpoint answers with its public shape ([`monitoring-health`](#monitoring-health)).',
    prodOnly: true,
    why: 'Without a monitor, you learn of an outage when someone reports it. The health endpoint answers anyone, so any monitor can ask it.',
    fix: 'In Sentry, open **Monitors**, **Add Monitor**, **Uptime**, and enter `https://<your site>/api/backend/health`, every minute. Any uptime service that sends a GET to the URL works too. See [Watch the health endpoint](/docs/operate/monitoring#watch-the-health-endpoint).',
  },
  'monitoring-usage-alerts': {
    checks: 'Production warns your team before usage runs away. Doctor reads the limits from `npx convex deployment usage-limits list --prod --json`.\n\nPasses with an active `warning` limit on at least one metric. When models go through the Convex AI Gateway (`@convex-dev/ai-sdk-provider` installed), `aiGatewayCostDollars` needs one too. Warns when one is missing, or when usage is past a limit. If the limits cannot be read, it passes and says so.',
    prodOnly: true,
    why: 'The deployment cannot read its own usage, so the backend raises no alert for it. Convex\'s `warning` usage limit is that alert, and on production it emails the team. It arrives before a bill, or before a `disable` limit pauses the whole app.',
    fix: 'Set one with `npx convex deployment usage-limits set --prod --metric functionCalls --window month --type warning --limit <calls>`. For the gateway, use `--metric aiGatewayCostDollars` with a limit in dollars. See [Alerts](/docs/operate/monitoring#alerts).',
  },
  'analytics-activation': {
    checks: 'A backend file records your activation event. It is the `app.…` kind that `defineBackend({ events: { activation } })` names in `backend/backend.ts`. Warns when no backend file records that kind. No finding for one of the package\'s own kinds, or when you name none: an account\'s first `app.*` event counts then.',
    why: 'The growth funnel counts a person as activated when that event is recorded for them. If nothing records it, the activation step stays at zero ([Measure growth](/docs/build/growth/measure#name-your-activation-event)).',
    fix: 'Record the kind where a person first gets value, with `backend.events.recordBackendEvent(ctx, { type })`. Or name a kind you already record.',
  },
  'monitoring-backend-exceptions': {
    checks: 'A reminder to turn on the backend\'s own exception reporting. It never fails. Reported under `--prod`, or once `MONITORING_DSN` is on the deployment. Queries and mutations cannot send a report, so their errors are reported where they are called.',
    why: 'Only the backend\'s own reporting sees every exception of a query or a mutation, with its real message.',
    fix: 'Turn it on in the deployment\'s dashboard, where it is a Pro plan setting. Your app needs no change.',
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
    `**Why it matters:** ${docs.why}`,
    `**Fix:** ${docs.fix}${docs.verify ? ` ${docs.verify}` : ''}`,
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
