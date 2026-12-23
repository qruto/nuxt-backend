import type { Rename } from '../index'
import { DOCTOR_ABSORBS_STATUS } from './sections'

/**
 * Where an app names a developer MCP tool: an agent's permission list,
 * which spells it `mcp__nuxt-backend__<tool>`, and the instructions written
 * for agents.
 */
const AGENT_FILES = ['.claude/settings.json', '.claude/settings.local.json', 'AGENTS.md', 'CLAUDE.md', '.cursor/**', 'README.md', 'docs/**', 'content/**']

/** A developer MCP tool's entry: found in the agent files by its permission name. */
function tool(from: string, to: string | null, change: Rename['change'], note: string): Rename {
  return { release: '0.7.0', kind: 'tool', from, to, change, section: DOCTOR_ABSORBS_STATUS, note, scope: AGENT_FILES, match: `mcp__nuxt-backend__${from}\\b` }
}

const CONVEX = 'the Convex CLI\'s own MCP server, `npx convex mcp start`, serves the deployment\'s tables, functions and logs'
const BILLING = 'the billing provider\'s dashboard, or its own MCP server or CLI, reads its account'
const EMAIL = 'Resend\'s dashboard, or its own MCP server or CLI, reads the account'
const HOSTING = 'the Vercel CLI, or Vercel\'s own MCP server, reads the deployments, their logs, the env and the firewall'

/**
 * 0.7.0's renames of the developer MCP server's tools (`npx nuxt-backend
 * mcp`): a few tools over the diagnostics engine and the commands, each
 * answering its command's `--json`. The tools that passed a provider's
 * console through are gone.
 */
export const MCP_RENAMES: readonly Rename[] = [
  tool('status', 'capabilities', 'reshaped', 'answers `{ deployment, project, status, capabilities }`, as `doctor --json` reports them'),
  tool('search-docs', 'docs', 'reshaped', 'one tool for the docs: `query` searches them'),
  tool('get-page', 'docs', 'reshaped', 'one tool for the docs: `path` reads a page'),
  tool('email-inbox', 'inbox', 'reshaped', 'answers the envelope `email inbox --json` prints, the messages and the newest code as `data`'),
  tool('catalog', 'billing_check', 'reshaped', 'answers the envelope of `billing check`, on every provider: doctor\'s billing findings, and what `billing sync` would change as `data.differences`'),
  tool('env', 'doctor', 'removed', 'doctor\'s env findings name each required name that is unset, and `env_push` with `dry_run` what a push would set; no tool lists the names'),
  tool('functions', 'doctor', 'removed', 'doctor\'s `function-contract` finding checks the deployment against the function contract'),
  ...['data-tables', 'data-documents', 'data-functions', 'data-query', 'data-run', 'data-logs', 'data-insights', 'data-env', 'data-env-set', 'data-env-remove'].map(name => tool(name, null, 'removed', CONVEX)),
  ...['billing-products', 'billing-customers', 'billing-subscriptions', 'billing-events', 'billing-webhook-deliveries'].map(name => tool(name, null, 'removed', `${BILLING}; \`billing_check\` compares its products with the catalog`)),
  ...['email-sent', 'email-get', 'email-domains', 'email-contacts', 'email-segments', 'email-send-test'].map(name => tool(name, null, 'removed', EMAIL)),
  ...['hosting-deployments', 'hosting-logs', 'hosting-env', 'hosting-firewall'].map(name => tool(name, null, 'removed', HOSTING)),
]
