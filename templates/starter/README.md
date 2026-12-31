# Nuxt backend starter

A Nuxt app with [`nuxt-backend`](https://nuxt-backend.dev) installed: passwordless sign-in with
passkeys and email codes, workspaces with emailed invitations and delivery-tracked email, all
running on a [Convex](https://convex.dev) deployment of your own. `backend/backend.ts` is the whole
backend: one `defineBackend` call, and the package's functions exported beside it. The other files
in `backend/` are the package's to keep, so the app has no custom backend code yet.

Around it is the site people see first: a home page that shows your prices, a blog, and what search
engines ask for. [Make it yours](#make-it-yours) says where each part is.

Look at the [Nuxt documentation](https://nuxt.com/docs/getting-started/introduction) and the
[nuxt-backend documentation](https://nuxt-backend.dev/docs/start) to learn more.

## Setup

Make sure to install dependencies:

```bash
# npm
npm install

# pnpm
pnpm install

# yarn
yarn install

# bun
bun install
```

With pnpm, `.pnpmfile.mjs` answers pnpm's build-script question (no dependency needs its script
here, so none runs) and makes the backend components resolvable for Convex; npm, Yarn and Bun
ignore it.

## Development Server

Start Convex and Nuxt on `http://localhost:3000`:

```bash
# npm
npm run dev

# pnpm
pnpm dev

# yarn
yarn dev

# bun
bun run dev
```

`dev` runs `nuxt-backend dev`. The first run logs you in to Convex, creates or attaches your dev
deployment, writes `CONVEX_DEPLOYMENT` to `.env.local` and provisions the deployment's env
(`AUTH_SECRET`, `SITE_URL`); then Convex and Nuxt run side by side in that terminal.

Open `/login` and sign in. With no email provider configured yet, the one-time code prints in the
same terminal. Until the first run writes `backend/_generated`, the `#backend/*` imports are
typed `any`.

## Try everything first

Pick **Start without an account** when the first run asks, and the deployment runs on this machine.
Sign in with a test address such as `delivered+you@resend.dev`; its code prints in the terminal. Then
click through the pages the module mounts: `/login`, `/settings` (the workspace and its members),
`/profile` and `/security`. Email reads `missing` until you connect the provider's sandbox below,
and billing is off until `backend/backend.ts` turns it on.
[Develop on real sandboxes](https://nuxt-backend.dev/docs/test/sandboxes) covers each provider's
test mode.

## Make it yours

| What | Where |
|---|---|
| The home page | `app/pages/index.vue`. The headline, the line under it and the description are placeholders, so write yours first |
| The name of your app | `backend.brand.name` in [`app.config.ts`](https://nuxt-backend.dev/docs/reference/configuration/app-config), for the pages and the emails, and `app.head.title` in `nuxt.config.ts` |
| Your colour | `--bk-accent` on `:root`, in `app/assets/main.css`. The buttons, the packaged pages and the drawings on the home page all follow it |
| The frame of the public pages | `app/layouts/site.vue`: the header and the footer of the home page, the prices, the blog and the legal pages. `nuxt.config.ts` lists them. Every other page is in `app/layouts/default.vue` |
| The first page after signing in | `app/pages/app/index.vue` |

The prices come from your catalog, `backend/billing.catalog.ts`. While the app sells nothing, the
home page has no prices and the header no link to them. Both show once `billing` is on in
`backend/backend.ts`.

### Write in the blog

A post is one Markdown file in `content/blog`, and the file's name is its address:

```md
---
title: Write your first post
description: One or two sentences on what the post is about.
date: 2026-12-31
---

The text starts here.
```

The two posts there are examples. Replace them with your own, or delete them.

`nuxt build` writes the blog to files, so a new post is online after a deploy, and reading one
never asks a database.

To have no blog, delete `content/`, `content.config.ts`, `app/pages/blog/` and
`app/utils/formatDay.ts`. In `nuxt.config.ts`, take out `@nuxt/content`, the `content` key and the two
`/blog` rules, and in `app/layouts/site.vue` the links to `/blog`.

### Be found in search

`/sitemap.xml` lists your public pages and every post, and `/robots.txt` tells search engines where
it is. Both need your address: set `NUXT_SITE_URL` to it, such as `https://example.com`, where the
app is built. On Vercel it is found without that.

`/legal/privacy` and `/legal/terms`, linked at the foot of each page, are drafts. Read and complete
them before you open the app to people ([Legal pages](https://nuxt-backend.dev/docs/ship/compliance/privacy)).

## Connect services

Email is optional until you connect it. Copy the names you need from `.env.example` into
`.env.local`, then push them to the dev deployment:

```bash
npx nuxt-backend env push
```

Billing, credits and AI are one key each of `defineBackend` in `backend/backend.ts`
([Project files](https://nuxt-backend.dev/docs/reference/configuration/project-files)). To sell, turn
billing on with first plans that fit your app: `subscription`, `ai-credits`, `lifetime`, `team` or `api`. They are in
`backend/billing.catalog.ts`, which `/pricing` shows. Make them yours, then, with a Polar sandbox
token in `.env.local`, push them to the provider's sandbox:

```bash
npx nuxt-backend add billing --catalog subscription
npx nuxt-backend billing sync   # creates the products, writes backend/billing.generated.ts, loads them into the deployment
```

The files in `backend/` whose first line is `// nuxt-backend: managed` are rewritten by the CLI when
a version of the package changes them (`init`, `dev`, `deploy`, `doctor --fix`). Delete
that line and the file is yours: the way to mount a Convex component of your own in
`convex.config.ts`. `api.lock.json` lists the public functions this version deploys; `doctor --fix`
rewrites it and says what a version adds.

`npx nuxt-backend doctor` checks the whole setup and says what is missing.

## Production

Build the application for production:

```bash
# npm
npm run build

# pnpm
pnpm build

# yarn
yarn build

# bun
bun run build
```

Locally preview production build:

```bash
# npm
npm run preview

# pnpm
pnpm preview

# yarn
yarn preview

# bun
bun run preview
```

A production deploy pushes `backend/` to your production deployment and builds the app against
it, in one command on your host (with a production `CONVEX_DEPLOY_KEY` in its environment):

```bash
npx nuxt-backend deploy --build
```

`npx nuxt-backend deploy` takes production there from your machine in one command: it links the
production deployment, pushes its env, deploys the backend, syncs the billing catalog, registers
both webhooks, writes the app's env into the Vercel project and runs `doctor --prod`.

## Deploy to Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fqruto%2Fnuxt-backend%2Ftree%2Fmain%2Ftemplates%2Fstarter&project-name=nuxt-backend-app&repository-name=nuxt-backend-app&products=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22convex%22%2C%22productSlug%22%3A%22convex%22%2C%22protocol%22%3A%22storage%22%7D%5D)

The button copies this app into your Git account, adds Convex through the Vercel Marketplace and
deploys it. `vercel.json` sets the build command, `npx nuxt-backend deploy --build`: it puts the
env the first push needs on the new production deployment, then ships the backend and the app
against it. The app starts on the providers' test modes; run `npx nuxt-backend deploy` from a clone
to make it live ([Start from the deploy template](https://nuxt-backend.dev/docs/ship/deploy/vercel#start-from-the-template)).

See [Deployment](https://nuxt-backend.dev/docs/ship/deploy) for the production env vars, and
the [Nuxt deployment documentation](https://nuxt.com/docs/getting-started/deployment) for hosts.
