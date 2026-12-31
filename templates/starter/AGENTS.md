<!-- nuxt-backend-start -->
## nuxt-backend

This app runs on [nuxt-backend](https://nuxt-backend.dev): a Nuxt module plus an all-in-one Convex
backend (passwordless auth, workspaces, email, webhooks). Every other domain is
one key of `defineBackend` in `backend/backend.ts`.

- Read `node_modules/nuxt-backend/skills/nuxt-backend/SKILL.md` first: the core skill, with the rules
  every change follows and the names that don't exist. The package ships its agent skills, so those
  copies match the installed version; the website documents the latest release.
- Each task has a task skill beside the core in `node_modules/nuxt-backend/skills/`:
  `nuxt-backend-auth`, `nuxt-backend-billing`, `nuxt-backend-growth`, `nuxt-backend-email`,
  `nuxt-backend-ai`, `nuxt-backend-data`, `nuxt-backend-ui`, `nuxt-backend-ship` and
  `nuxt-backend-upgrade`. `init` copies them all into `.agents/skills/` too.
- After an upgrade, `npx nuxt-backend init --agents` refreshes those copies and rewrites this
  section for the new version.
- `backend/` holds the Convex functions (`convex.json` points there). `backend/backend.ts`
  configures the package (`defineBackend`) and exports its functions; add your own beside it.
  Never edit a file that starts with `// nuxt-backend: managed`, `config.generated.ts` or
  `backend/_generated/`: the CLI, the module and `convex dev` rewrite them.
- The app imports them through `#backend/api` and `#backend/dataModel`. Composables such as
  `useAuth` and `useWorkspace` are auto-imported.
- Names are neutral: auth, email, backend. Keep provider names out of app code, labels and
  env var names.
- After a change, run `npx nuxt-backend check` before you call it done: types, tests and setup in
  one run. It names what it could not check: all of `backend/`, until the backend has run once.
- `npx nuxt-backend dev` runs Convex and Nuxt together, and `npx nuxt-backend doctor` checks the
  whole setup. `npx nuxt-backend env push` syncs `.env.local` to the deployment.
- The CLI never prompts: every input is a flag, `--json` prints one JSON document, and `--help`
  ends with what a command may change. To sign in on a dev deployment without a mailbox, request a
  code for `delivered+agent@resend.dev` and read it with
  `npx nuxt-backend email inbox delivered+agent@resend.dev --json`.
- The deployment's env: `AUTH_SECRET` and `SITE_URL` are required; `EMAIL_*` and the names of
  the domains `backend.ts` turns on are optional. `CONVEX_DEPLOYMENT` belongs to the Convex CLI:
  read it, never rename it.
- Docs for agents: https://nuxt-backend.dev/llms.txt.
- The `nuxt-backend` server in `.mcp.json` (`npx nuxt-backend mcp`) answers `check`,
  `doctor`, the capabilities, the upgrade plan, the billing check, the dev inbox and the docs, each
  as its command's `--json`. `fix`, `upgrade` and `env_push` plan first, and write only with
  `dry_run: false` and `confirm: true`.
- For Convex itself, `npx convex ai-files install` writes its guidelines.
<!-- nuxt-backend-end -->
