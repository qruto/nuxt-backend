---
title: Build with a coding agent
description: "Give your coding agent the rules of nuxt-backend and the tools to check its own work. One prompt installs the package, and every app comes with the skills of its version."
kind: landing
capability: tools
navigation:
  title: Overview
  icon: i-lucide-sparkles
---

Your agent can install the package and build on it. Open your project in Claude Code, Codex, Cursor or Copilot, and paste the prompt from [Installation](/docs/start/installation#install). The agent adds the package, starts the app without an account and checks that you can sign in. It asks before it uses an account of yours, and it never prints a secret.

Is the package installed already? Then there is nothing to do: `npx nuxt-backend init` wrote what an agent needs into your project.

| Your agent gets | What it is for |
|---|---|
| [Skills](#skills) | The rules of the package, and how to do each task |
| [Agent files](/docs/start/agents/agent-files) | `AGENTS.md`, `.mcp.json` and a copy of the skills, in your project |
| [The developer MCP server](/docs/start/agents/developer-mcp) | Tools that check your app, plan an upgrade, compare your billing and read test mail |
| [Docs for agents](/docs/start/agents/docs-for-agents) | This site as Markdown, and as an MCP server |

## Skills

A skill is a short guide an agent reads before it works. The agent always reads the core skill. It tells the agent which other one a task needs.

<!-- generated:agent-skills (pnpm docs:lookups, from src/guidance/skills.ts) -->

| Skill | What it covers |
|---|---|
| `nuxt-backend` | The ground rules, install, the CLI and env, and where each task lives |
| `nuxt-backend-auth` | Sign-in, sessions, passkeys, roles, user-scoped functions, workspaces and invitations, invite codes and the waitlist, the admin console with impersonation, the activity trail, consents, and account export and deletion |
| `nuxt-backend-billing` | The catalog, plans, checkout, the portal, feature gates, plan quotas and credits |
| `nuxt-backend-growth` | Launch phases, offers, referrals, gifts, lifecycle email and the funnel |
| `nuxt-backend-email` | Transactional email, templates, delivery tracking, the dev inbox and notifications |
| `nuxt-backend-ai` | Metered AI actions, streams and the job queue |
| `nuxt-backend-data` | The function tiers, queries and mutations, errors, search, workflows, uploads, share links, presence, retention, tokens and the Convex components for counts, queues, cached actions, crons and migrations |
| `nuxt-backend-ui` | The packaged pages and components, their parts, theming, labels, translation, slots, the headless composables and eject |
| `nuxt-backend-ship` | Provider setup, tests, deploying, production checks, monitoring, flags and kill switches, webhooks and rate limits |
| `nuxt-backend-upgrade` | Moving an app to a new version, and every name a release renamed or removed |

<!-- /generated:agent-skills -->

They come with the package, in `node_modules/nuxt-backend/skills/`, so they describe the version you have. `init` copies them to `.agents/skills/`, where most agents look. Each one has a `references/` folder with the names it covers, generated from the code. So a name in a skill always exists.

To give them to an agent outside an app:

```bash
npx skills add https://nuxt-backend.dev --skill '*'
```

Name one skill instead of `'*'` to take only that. These copies follow the newest docs, so inside an app prefer the ones `init` wrote.

### Keep them on your version

After an [upgrade](/docs/operate/releases/upgrade), refresh them:

```bash
npx nuxt-backend init --agents
```

`npx nuxt-backend doctor` warns while they describe another version.

## The Claude Code plugin

In Claude Code, one plugin brings the skills, the developer MCP server and the docs MCP server to every project you open:

```text
/plugin marketplace add qruto/nuxt-backend
/plugin install nuxt-backend@nuxt-backend
```

Its servers are named `nuxt-backend` and `nuxt-backend-docs`. Update it with `/plugin marketplace update nuxt-backend`.

The plugin has the newest skills, and your project has those of its own version. The project's copy is the one to follow, and its `AGENTS.md` says so. If a project lists the developer server in its `.mcp.json` too, turn one of the two off in `/mcp`.

## How an agent checks its work

- **Look for problems.** `npx nuxt-backend doctor --json` lists each one with its fix ([Diagnose your setup](/docs/test/doctor)).
- **Sign in without a mailbox.** On a development deployment, ask for a code as `delivered+agent@resend.dev`, then read it with `npx nuxt-backend email inbox delivered+agent@resend.dev --json` ([Dev inbox](/docs/test/dev-inbox)).
- **Run the tests.** [Function tests](/docs/test/functions) and [page tests](/docs/test/pages) need no deployment.
- **Look a name up.** The [docs MCP server](/docs/start/agents/docs-for-agents#the-docs-mcp-server) answers whether a component, a composable or a variable exists, and what replaced an old one.

## Good to know

- **For AI features your app sells**, see [AI](/docs/build/ai).
- **Your users' agents** can't sign in to your app yet ([Roadmap](/docs/start/roadmap#service-app-features)).

## In this section

::card-group
  :::card{icon="i-lucide-file-cog" title="Agent files" to="/docs/start/agents/agent-files"}
  What `init` writes for agents, and how it fits with the files you have.
  :::

  :::card{icon="i-lucide-terminal" title="Developer MCP server" to="/docs/start/agents/developer-mcp"}
  Tools that know the state of your project. They change nothing without your yes.
  :::

  :::card{icon="i-lucide-file-text" title="Docs for agents" to="/docs/start/agents/docs-for-agents"}
  Every page as Markdown, and the docs as an MCP server.
  :::
::
