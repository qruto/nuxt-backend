---
title: Build with a coding agent
description: "Give your coding agent the rules of nuxt-backend and the tools to check its own work. One prompt installs the package, and every app comes with the skills of its version, the files agents read, and a developer MCP server."
kind: how-to
capability: tools
navigation:
  title: Overview
  icon: i-pixelarticons-robot
---

Your agent can install the package and build on it. Open your project in Claude Code, Codex, Cursor or Copilot, and paste the prompt from [Installation](/docs/start/installation#install). The agent adds the package, starts the app without an account and checks that you can sign in. It asks before it uses an account of yours, and it never prints a secret.

If the package is installed already, there is nothing to do: `npx nuxt-backend init` wrote what an agent needs into your project.

| Your agent gets | What it is for |
|---|---|
| [Skills](#skills) | The rules of the package, and how to do each task |
| [Agent files](#agent-files) | `AGENTS.md`, `.mcp.json` and a copy of the skills, in your project |
| [The developer MCP server](#the-developer-mcp-server) | Tools that check your app, plan an upgrade, compare your billing and read test mail |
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

After an [upgrade](/docs/operate/releases/upgrade), [refresh them](#refresh-them-or-skip-them).

## Agent files

`npx nuxt-backend init` writes three things for coding agents. It adds to the files you have, and leaves your own text alone.

| File | What is in it | If you have one |
|---|---|---|
| `AGENTS.md` | A section with the rules, the commands, and where the skills and the docs are | The section goes at the end, between two markers |
| `.mcp.json` | The [developer MCP server](#the-developer-mcp-server) | The server joins the others |
| `.agents/skills/` | A copy of each [skill](#skills) | Only missing skills are added |

The server entry:

```json [.mcp.json]
{
  "mcpServers": {
    "nuxt-backend": {
      "command": "npx",
      "args": ["nuxt-backend", "mcp"]
    }
  }
}
```

The server needs `@modelcontextprotocol/sdk`, so `init` adds that to your `devDependencies`. Run your package manager's install afterwards.

Commit these files, so everyone's agent reads the same thing.

### With Claude Code

Claude Code reads `AGENTS.md` by itself, from version 2.1.277 on. There is nothing to set up.

If your project has a `CLAUDE.md`, Claude Code reads that file instead. Add this line to it, and it reads both:

```md [CLAUDE.md]
@AGENTS.md
```

A `CLAUDE.local.md` or a `.claude/CLAUDE.md` counts too. In the second, write `@../AGENTS.md`. `init` tells you when the line is missing, and never edits these files. Claude Code's docs have [the full rules](https://code.claude.com/docs/en/memory#agents-md).

Claude Code finds skills in `.claude/skills/`. `init` links each one from there when Claude Code runs it, or when your project has one of the files above or a `.claude/` folder.

### Refresh them, or skip them

| Command | What it does |
|---|---|
| `npx nuxt-backend init` | Writes what is missing |
| `npx nuxt-backend init --agents` | Rewrites the section, the server and the skills for your version, and touches nothing else |
| `npx nuxt-backend init --no-agents` | Writes no agent files |

`npx nuxt-backend doctor` reports [`agent-files`](/docs/reference/cli/diagnostics#agent-files) when they are missing or describe another version.

## The developer MCP server

[MCP](https://modelcontextprotocol.io), the Model Context Protocol, is how a coding agent calls tools outside itself. `npx nuxt-backend mcp` starts a server with tools that check, repair and upgrade your project. Claude Code and most agents start it themselves, from the `.mcp.json` that `npx nuxt-backend init` writes.

Ask your agent "is my app ready to deploy?", and it calls `doctor` instead of guessing.

### Its tools

| Tool | What the agent gets | The same as |
|---|---|---|
| `check` | Whether a change is done: type errors, failed tests and what is wrong in the setup | [`check --json`](/docs/reference/cli#check) |
| `doctor` | Every problem with its fix, for the whole app or one part | [`doctor --json`](/docs/reference/cli#doctor) |
| `capabilities` | Which parts are `live`, in `test`, `missing` or `failing`, and which variables they lack | The first part of `doctor --json` |
| `upgrade_plan` | What an upgrade would change | [`upgrade --dry-run --json`](/docs/reference/cli#upgrade) |
| `billing_check` | Where your payment provider and your catalog differ | [`billing check --json`](/docs/reference/cli#billing-check) |
| `inbox` | The sign-in codes sent to a test address | [`email inbox --json`](/docs/reference/cli#email-inbox) |
| `docs` | A search of these docs, or one page | The [docs MCP server](/docs/start/agents/docs-for-agents#the-docs-mcp-server) |
| `fix` | Repairs your development setup | [`doctor --fix --json`](/docs/reference/cli#doctor) |
| `upgrade` | Runs the upgrade on your development deployment | [`upgrade --json`](/docs/reference/cli#upgrade) |
| `env_push` | Sends `.env.local` to your development deployment | [`env push --json`](/docs/reference/cli#env-push) |

For a provider's own data, such as products at Polar or emails at Resend, use that provider's MCP server. Convex has one too: `npx convex mcp start`.

### What it changes, and where

- **It shows a plan first.** `fix`, `upgrade` and `env_push` take `dry_run`, true by default, and answer what they would do. They write only with `dry_run: false` and `confirm: true`, which the agent sends once you agree.
- **It writes to development only.** A tool that writes is refused when your project points at any other deployment. With `npx nuxt-backend mcp --prod` the agent can look at production, and no tool that writes is listed.
- **It reads codes in development only.** `inbox` is refused on any other deployment.
- **It never returns a secret.** `env_push` names the variables, not their values.
- **It runs on your machine.** It opens no port, and only the agent that started it can use it.

### Connect it by hand

If [`init`](#agent-files) didn't, add it yourself. The server needs one package:

```bash
npm install -D @modelcontextprotocol/sdk
```

In Claude Code:

```bash
claude mcp add --scope project nuxt-backend -- npx nuxt-backend mcp
```

In Cursor:

```json [.cursor/mcp.json]
{
  "mcpServers": {
    "nuxt-backend": {
      "command": "npx",
      "args": ["nuxt-backend", "mcp"]
    }
  }
}
```

In VS Code:

```json [.vscode/mcp.json]
{
  "servers": {
    "nuxt-backend": {
      "type": "stdio",
      "command": "npx",
      "args": ["nuxt-backend", "mcp"]
    }
  }
}
```

## The Claude Code plugin

In Claude Code, one plugin brings the skills, the developer MCP server and the docs MCP server to every project you open:

```text
/plugin marketplace add qruto/nuxt-backend
/plugin install nuxt-backend@nuxt-backend
```

Its servers are named `nuxt-backend` and `nuxt-backend-docs`. Update it with `/plugin marketplace update nuxt-backend`.

The plugin has the newest skills, and your project has those of its own version. The project's copy is the one to follow, and its `AGENTS.md` says so. If a project lists the developer server in its `.mcp.json` too, turn one of the two off in `/mcp`.

## How an agent checks its work

- **Ask whether a change is done.** `npx nuxt-backend check --json` runs the type check, the tests and the setup checks. It passes only when nothing failed, and says what it could not check ([`check`](/docs/reference/cli#check)).
- **Look for problems in the setup.** `npx nuxt-backend doctor --json` lists each one with its fix ([Diagnose your setup](/docs/test/doctor)).
- **Sign in without a mailbox.** On a development deployment, ask for a code as `delivered+agent@resend.dev`, then read it with `npx nuxt-backend email inbox delivered+agent@resend.dev --json` ([Dev inbox](/docs/test/sandboxes#read-test-mail-in-the-dev-inbox)).
- **Write tests.** [Function tests](/docs/test/functions) and [page tests](/docs/test/pages) need no deployment.
- **Look a name up.** The [docs MCP server](/docs/start/agents/docs-for-agents#the-docs-mcp-server) answers whether a component, a composable or a variable exists, and what replaced an old one.

## Good to know

- **An agent in the cloud** may work where only some websites can be reached. Then `npx nuxt-backend dev --anonymous` stops, and names every host to allow in that environment's network settings.
- **For AI features your app sells**, see [AI](/docs/build/ai).
- **Your users' agents** can't sign in to your app yet ([Roadmap](/docs/start/roadmap#service-app-features)).
- **Write around the markers, not between them.** `<!-- nuxt-backend-start -->` and `<!-- nuxt-backend-end -->` mark the section, and a refresh replaces what is between. If one is missing or doubled, `init` changes nothing and exits with `1`.
- **Skills you installed with the skills CLI stay with it.** They are in your `skills-lock.json`, and `init` leaves them alone. To match your version: `npx skills add ./node_modules/nuxt-backend/skills --skill '*' -y`.
- **pnpm 12 offers the same skills.** Say no, or your agent sees each one twice ([Using strict pnpm](/docs/start/installation#using-strict-pnpm)).
- **For Convex itself**, `npx convex ai-files install` adds Convex's own guidelines to your project.

## Related

- [Docs for agents](/docs/start/agents/docs-for-agents): every page as Markdown, and the docs as an MCP server.
- [`init`](/docs/reference/cli#init): every option.
- [Project files](/docs/reference/configuration/project-files): the other files `init` writes.
