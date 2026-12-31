---
name: test-nuxt-backend
description: "Sandbox matrix: check nuxt-backend's billing by hand in the playground, four payment providers (Polar, Stripe, Dodo, Creem) by eleven flows, on their test modes. Use to run the matrix before a release, to check one provider or one flow after a billing change, or to sign in to the playground and drive it in a browser."
---

# Test nuxt-backend

A **cell** is one flow on one provider. The run fills the 44 cells of the grid in [`references/providers.md`](references/providers.md). A cell passes on **evidence**: a row, a balance or a provider's record you read after the step, never a page that looks right.

For one provider or one flow, do steps 1 to 3, then only its cells.

## Rules

- **Test data only.** Sandbox keys, the providers' published test cards, made-up names. Every address is `delivered+<label>@resend.dev`.
- **A development deployment only**: a cloud one (`CONVEX_DEPLOYMENT=dev:…` in the root `.env.local`), or the one on this machine that `pnpm try` makes (`templates/panels/.env.local`). Never a production deployment, never `--prod`, and no `CONVEX_DEPLOY_KEY` in the shell.
- **Keys stay unseen.** Go through `scripts/provider.mjs`, which reads them from `.env.sandbox` and prints names alone. Never `cat` an env file, and never run `convex env list` or `convex env get` on a key.
- **Send no mail.** The Resend account is shared with real apps, and its daily quota is small: a mail to a test address counts too. Never start `pnpm try` with `--email`, and take the key off the cloud deployment before a run there (step 1). Sign-in codes print in the terminal.
- **Refund only through the playground's `backend:refundOrder`** (flow 8), never in a provider's dashboard or API: the app's own path is what is tested.
- **Type the test card into the card fields.** On Creem, never press Google Pay: it offers the person's real card.
- **Ask the person first** for anything that deletes data (`pnpm db:reset`), makes an account or a store, or accepts terms. A CAPTCHA or a login is theirs to do.

## 1. Start the playground

Choose where to run:

- **On this machine**, when the cloud deployment is busy, close to its plan's limits, or older than the code. `PORTLESS=0 pnpm try` in a tab of its own, then browse the `http://localhost:<port>` it prints. It needs `.env.sandbox`, and nobody pushes to it but you. It starts only with Polar or no provider set: after a run on another one, `npx convex env remove BILLING_PROVIDER` in `templates/panels/` first, then `switch` again. Every `provider.mjs` command takes `--local`, and `npx convex` runs in `templates/panels/`. No provider can reach this machine, so `listen` brings the events (step 3).
- **On the cloud dev deployment**, for the provider's own delivery and retries. It needs `.env.local` and `.env.sandbox` at the root of this checkout, and a deployment nobody else is pushing to.

For the cloud deployment:

1. `git status --short templates/panels/backend` prints nothing: step 5 restores these files.
2. `npx convex env remove EMAIL_API_KEY`: no mail goes out until step 5 puts it back.
3. `pnpm dev`, in the background. It pushes `templates/panels/backend` and serves the app.
4. `npx convex env get SITE_URL` prints the **origin**. Browse that exact origin, port included: on any other, a code request answers 403 `INVALID_ORIGIN`. Where the origin has a port, portless must run on it; on the maintainer's machine (`:8443`) replace `pnpm dev` with:

   ```sh
   pnpm dev:prepare
   PORTLESS_STATE_DIR=~/.portless-nuxt-backend PORTLESS_LAN=0 PORTLESS_TLD=localhost PORTLESS_SYNC_HOSTS=0 pnpm exec run-p -r dev:convex-component dev:playground
   ```

A push that fails on rows from an older schema needs `pnpm db:reset`: ask first.

The catalog has a 14-day trial on Studio, and a person's first checkout would start it. For flows 1 to 9, take `trial` out of `templates/panels/backend/billing.catalog.ts`.

**Done when** `<origin>` draws Panels and the terminal says that the Convex functions are ready.

## 2. Seed the people

Make the first four anew for each provider. A trial is given once per person, and old rows blur the evidence.

| Person | Flows |
|---|---|
| buyer | 1 to 9 |
| trial-a | 10 |
| trial-b | 11 |
| spare | the declined card, a person who never paid, a flow to repeat |
| admin, one for the whole run | refunds, the webhook log |

1. Open `<origin>/login` and sign in with `delivered+<label>@resend.dev`. The label is 16 or more lowercase letters and digits, random: whoever knows it can read the codes.
2. Read the code in the terminal of `pnpm try` or `pnpm dev`: a `development` deployment prints each one there (`Email OTP (sign-in) for <address>`).
3. Give the admin the role, after the first sign-in: `npx convex run backend:setUserRole '{"email":"<address>","role":"admin"}'`. If your permissions refuse `convex run`, hand this line to the person.

Keep each person in a browser session of their own (`agent-browser --session <person>`).

**Done when** each buyer's `/pricing` shows the Free plan with 30 credits, and the admin's `/admin` opens.

## 3. Switch the provider

```sh
P=.agents/skills/test-nuxt-backend/scripts/provider.mjs
node $P stripe switch --dry-run   # what would change
node $P stripe switch             # the key, the secret, then billing sync
node $P stripe cli billing check
node $P stripe cli doctor
```

`.env.sandbox` holds `<PROVIDER>_ACCESS_TOKEN`, and `<PROVIDER>_WEBHOOK_SECRET` for Stripe and Creem. Creem test stores expire: `node $P creem store` makes a new one (ask first).

On this machine, add `--local` to each, and hand the events over from a terminal of its own, after the switch:

```sh
node $P stripe listen --local      # until Ctrl-C, which puts the provider's side back
```

Stop it before the next switch. Dodo's events come through its own CLI, so `listen` takes its path too: `npm pack dodopayments-cli` in an empty folder outside the repository (a download: ask first), unpack it, and give `<folder>/package/dist/index.js` as the last argument. The script runs it with the test key and an empty home, and removes the endpoint it leaves at Dodo.

The sync writes product ids to `templates/panels/backend/billing.generated.ts`, and the running `pnpm dev` pushes them. Read the provider's part of `references/providers.md` before you go on: its webhook, its cards, its limits.

**Done when** `billing check` finds nothing missing, `doctor` reports no billing error (run from the root, it may fail "Page paths": that is not about billing), and flow 1 leaves a `webhookDeliveries` row with outcome `ok`. Without that row, fix the endpoint or its secret: `webhookTallies` says whether requests arrive and fail (`invalid_signature`, `missing_secret`).

## 4. Run the flows

Follow [`references/flows.md`](references/flows.md) in order: each flow starts where the one before it ends. Read evidence with:

```sh
npx convex data <table> --component backend --order desc --limit 5 --format jsonLines
node $P <provider> api GET <path>   # what the provider itself holds
```

Write each cell down as you leave it: `pass`, `fail`, `cannot` (the provider has no such thing, and the app refuses or hides it as the grid says) or `not run` with the reason. Note the evidence beside it: table, id, values before and after. On a `fail`, keep the rows, the delivery id and a screenshot, then carry on with the spare person.

**Done when** all eleven flows of the provider have a result and its evidence. Then go back to step 2 for the next provider. Finish one before you switch: a delivery of the last provider no longer verifies after it.

## 5. Put it back

1. In the app, cancel what is still subscribed, so that no renewal arrives later.
2. `git restore templates/panels/backend/billing.catalog.ts templates/panels/backend/billing.generated.ts`.
3. `node $P polar switch`, then restore the generated file once more.
4. Stop the dev server you started.
5. On the cloud deployment, give the mail key back: `pnpm cli env push`, which sends the names it lacks from the root `.env.local`.

**Done when** `git status --short templates/panels/backend` prints nothing. Report the grid with its evidence, each `fail` with what you expected and what you read, and each recipe in `references/providers.md` that the run proved or disproved. Correct that file in the same change.
