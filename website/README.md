# The documentation site

The Nuxt app behind the docs and the landing page. It has no backend of its own: the playground is
[`templates/panels`](../templates/panels), an app people run on their own machine
([Run the playground](https://nuxt-backend.dev/docs/start/playground)).

It deploys to Vercel. The `vercel.json` next to this file is its whole configuration, because the
Vercel project's **Root Directory** is set to `website`.

## Why `buildCommand` isn't just `nuxt build`

The site depends on `nuxt-backend` and loads it as a Nuxt module. pnpm links the repository root
into `node_modules`, but that link points at a package whose `dist/` is gitignored. On a fresh
clone the build dies before rendering anything (`Failed to load tsconfig '../.nuxt/tsconfig.json'`,
then `Cannot resolve module "nuxt-backend"`). So the command builds the package first:

- On a shallow clone, which Vercel's is, it first fetches the rest of the history from the
  public repository. The docs date each page by its last commit, and the sitemap's `lastmod`
  comes from that date, so a page last changed before the clone would go undated. If the fetch
  fails, those pages go undated, never wrongly dated, and the build goes on.
- `nuxt-module-build prepare` generates the repository root's `.nuxt/tsconfig.json`. Without it
  `nuxt-module-build` can't resolve compiler options.
- `build:nuxt-module` and `build:convex-component` then build the module and the Convex
  component, all the site loads, never the stub `dev:prepare:lib` makes (it symlinks
  `dist/runtime` at `src/`, fine for development, not for a deploy). Not `dev:prepare:lib` plus
  `build`: the module build cleans `dist/` first, throwing away the stub and the component
  `dev:prepare:lib` had built, and `build` also builds the DevTools panel, which only a dev server
  serves. That pair cost about half a minute of every deploy.
- Then the site's own `nuxt build`. It needs no deployment and no key: the site loads the module with
  all of its pages off, and `modules/no-backend-client.ts` keeps the backend client out of the browser.
- Last, on Vercel only, the script deletes `node_modules`. After every build Vercel packs
  `node_modules` into a build cache, about a minute of billed post-build time for ~280 MB, and no
  build restores it (`VERCEL_FORCE_NO_BUILD_CACHE`, below). The output in `.vercel/output` is
  self-contained, so with the dependency trees gone that step has next to nothing to pack.

The steps live in `vercel-build.sh`, which `vercel.json` runs: Vercel caps `buildCommand` at 256
characters, and `vercel.json` allows no comments — its schema rejects unknown properties,
including `$comment`. That's what this file and the script's comments are for.

## What deploys

Nothing deploys by itself. `git.deploymentEnabled` is `false` in `vercel.json`, so neither a merge to
`main` nor a push to any other branch builds on Vercel: build minutes go to deploys someone asked
for. Keeping the rule in `vercel.json` rather than in the dashboard's Ignored Build Step keeps it
reviewed with the code; leave that dashboard setting on Automatic.

To deploy nuxt-backend.dev, check first that `main` is at the commit you mean to ship and that its
CI is green: `gh run list --branch main --workflow ci.yml --limit 1`. The build takes the head of
the branch. Then open the project in
Vercel, choose **Create Deployment** and pick `main`, the production branch, which holds the
released version. That one build ships the site with everything
merged since the last deploy. Deploy from Git, not with
`vercel deploy` from a checkout: that uploads the local folder, uncommitted changes included,
without the Git history the docs' page dates come from.

The next release is built on its own line, `release/<line>` (RELEASE.md), and has no preview
deployment. CI's `website` job type-checks and builds the site on every pull request that changes
it; to read a line's docs before they ship, run the site locally.

A Git deployment also runs `vercel.json`'s `ignoreCommand`, `vercel-ignore.sh`. It compares the
commit with the last one that deployed (`VERCEL_GIT_PREVIOUS_SHA`) and skips the build when every
change is in CI (`.github/`), the tests, `templates/` or `examples/`, the DevTools panel, `budgets.json` or the repository notes the site never
renders (`CONTRIBUTING.md`, `SECURITY.md`, `AGENTS.md`, …). Everything else builds: `website/`,
`src/`, `skills/`, `scripts/`, the lockfile and any path the script doesn't name. So does a commit
it can't decide, such as the first deployment of a branch or a previous commit it can't fetch. To
rebuild the same commit, after an environment variable change for example, use **Redeploy** and
uncheck *Use project's Ignore Build Step*.

## Settings that live in Vercel, not here

| Setting | Value | Why |
| --- | --- | --- |
| Root Directory | `website` | The app isn't at the repository root |
| Include source files outside the Root Directory | **on** | The package is built from the repo root |
| Node.js version | 24.x | `engines.node` |
| Build machine | **Standard**, fixed (Settings → Build and Deployment → Build Machine), not Elastic | Build minutes are billed per vCPU. Elastic moved the project to the 8-vCPU Enhanced machine for its long builds, doubling the price of every minute, while the build averages about one busy core (prerendering, the Nitro bundle and `tsc` are mostly single-threaded) and peaks near 5 GB, within Standard's 8 GB |
| Production Branch | `main` | `main` holds the released version (*What deploys* above) |
| Preview deployments | **off** (Settings → Git) | No branch gets a preview (*What deploys* above) |
| `ENABLE_EXPERIMENTAL_COREPACK` | `1` | Uses the `packageManager` pin instead of Vercel's own pnpm |
| `VERCEL_FORCE_NO_BUILD_CACHE` | `1` | No restored `node_modules`: with the hoisted linker, a cached tree plus a changed lockfile fails `pnpm install` with `ERR_PNPM_EEXIST` on the nested `node_modules` it tries to rename. The install costs a minute more and is deterministic. Vercel still packs a cache after each build, so `vercel-build.sh` deletes `node_modules` first (above) |
| Production env | `NUXT_SITE_URL=https://nuxt-backend.dev` | The canonical origin. Nothing of Convex, email, billing or auth: the site has no backend |
| Speed Insights | **on** (its tab → Enable) | The site loads its script from `/_vercel/…` in a Vercel build (`shared/vercel.ts`); until it is on, the script answers 404 |
| Web Analytics | **off** | The site doesn't count its visitors, and [This site's privacy](https://nuxt-backend.dev/docs/operate/releases/site-privacy) says so. Turning it on takes `@vercel/analytics/nuxt` in `INSIGHTS_MODULES` and a row on that page |
| Security → OIDC federation | **on** (the default), and the team can use the AI Gateway, on a paid plan | The docs assistant reaches its model with the deployment's OIDC token: no `AI_GATEWAY_API_KEY` on the project. It asks only providers that keep no questions and train on none (`zeroDataRetention`, `disallowPromptTraining`), which a Hobby team is refused. Without a token at build time the assistant is left out |
| Firewall rules | `docs-assistant`, `docs-mcp` (below) | The edge rate limits `server/middleware/0.firewall.ts` checks; an id with no rule lets every request through |
| AI Gateway → Budgets | a project budget (`vercel ai-gateway budgets set project <name> --limit <usd> --refresh-period monthly`) | Every docs-assistant question is a billed model call from an anonymous visitor: the budget caps the month whatever the rate limits let through |
| Integrations → Sentry | installed and linked to this project | It sets `NEXT_PUBLIC_SENTRY_DSN` and the source-map names; the package's monitoring capability wires `@sentry/nuxt` from them at build |
| Automatically expose System Environment Variables | **on** (the default) | The functions read `VERCEL` and `VERCEL_ENV` to check the Firewall |

## Rate limits at the edge

`server/middleware/0.firewall.ts` asks the Vercel Firewall about three endpoints before they answer, each
against a rule of its own (`shared/firewall.ts`). Create each one in the dashboard: Firewall → Configure →
New Rule, **If** `@vercel/firewall` equals the id, **Then** Rate Limit, fixed window, counted by IP, `429`;
then Publish.

| Rule id | Counts | Budget per IP |
| --- | --- | --- |
| `docs-assistant` | the docs assistant's chat endpoint, `/__docus__/assistant` | 10 requests / 60 s |
| `docs-mcp` | the docs MCP: `/mcp` on `mcp.nuxt-backend.dev`, and `/api/docs-mcp` on the site | 120 requests / 60 s |

A request the site makes to itself (the docs host handing `/mcp` to `/api/docs-mcp`, the assistant reading
the docs) is not counted again, and the check hands the Firewall no cookies or tokens.
Off Vercel the middleware does nothing, and before a rule exists the Firewall lets the request through;
the per-IP limits in `nuxt.config.ts` (10 a minute for the assistant, 120 for the docs MCP) hold in every
server instance either way. [Deploy to Vercel](https://nuxt-backend.dev/docs/ship/deploy/vercel) is the
same setup written for apps.

## The preview on a pull request

Vercel builds `main` only, so the website has no per-branch preview: CI's `website` job builds
and type-checks it instead. The one preview is the package itself: the pkg.pr.new comment opens
`templates/starter` on StackBlitz, a real Nuxt app running the pull request's *package build*,
with **your** Convex (`npm run dev` logs you in to Convex in the StackBlitz terminal).

## Running it locally

```sh
pnpm dev:website  # from the repository root: the docs site alone
pnpm dev          # the docs site, and the playground (templates/panels) on your own deployment
```

The docs assistant stays out of a local build unless `.env.local` holds an `AI_GATEWAY_API_KEY`
(`shared/assistant.ts`); with one, every question is a billed model call on that key. An OIDC token
`vercel env pull` wrote there does not count, and neither does the `VERCEL="1"` it writes beside it
(with `VERCEL_ENV="development"`). Vercel's Speed Insights module and the Firewall check stay out of every
build and server that is not on Vercel.

## The docs MCP host

The docs answer as a read-only MCP server at `https://mcp.nuxt-backend.dev/mcp`
([Docs MCP](https://nuxt-backend.dev/docs/start/agents/docs-for-agents#the-docs-mcp-server)). It is this same app on a second
host: `server/middleware/docs-mcp-host.ts` answers `/mcp` on any host whose first label is `mcp`
from the docs MCP's route, `/api/docs-mcp`, so there is no rewrite in `vercel.json` and no second
project. On that host the middleware answers 404 for `/mcp/*`, lets the MCP
server card (`/.well-known/mcp/server-card.json`) through to the site's route, which describes the
docs MCP and is never prerendered, and
sends every other path to the site with a 308, so the site stays on one
origin. Prerendered files are the exception: Vercel serves them before the function on any host,
each with its canonical link to the site.

The host has to exist before `main` is next deployed to production, as every surface
that names the URL (the docs host's server card, llms.txt, the page header, the docs) goes live
with it. The host only needs to reach the project:

1. Vercel → the project → Settings → Domains → add `mcp.nuxt-backend.dev`, serving production (no
   redirect to the apex: the middleware tells the hosts apart, and `/mcp` must answer there).
2. At the DNS provider, the `CNAME` Vercel asks for, `mcp` → `cname.vercel-dns.com`.
3. `node scripts/check-website-agents.mjs --origin https://nuxt-backend.dev` then calls every
   tool on the host, as the weekly job does.

Locally, `https://mcp.nuxt-backend.localhost/mcp` reaches the dev server once the portless proxy
routes subdomains to their parent: start it with `portless proxy start --wildcard` (or set
`PORTLESS_WILDCARD=1` before the first `pnpm dev` starts it). Without that,
`https://nuxt-backend.localhost/api/docs-mcp` is the same server.
