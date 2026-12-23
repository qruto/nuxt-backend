import { vi } from 'vitest'

/**
 * The variables `std-env`'s `detectAgent` reads to tell a coding agent runs
 * the CLI. The suite itself often runs under one, so a test of a person at a
 * terminal unsets them all.
 */
const AGENT_ENV = ['AI_AGENT', 'CLAUDECODE', 'CLAUDE_CODE', 'REPL_ID', 'GEMINI_CLI', 'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'OPENCODE', 'AUGMENT_AGENT', 'GOOSE_PROVIDER', 'JUNIE_DATA', 'JUNIE_SHIM_PATH', 'COPILOT_AGENT', 'COPILOT_CLI', 'CURSOR_AGENT', 'EDITOR', 'TERM_PROGRAM']

/** No CI and no coding agent: what a person at a terminal runs the CLI as. Undone by `vi.unstubAllEnvs()`. */
export function asPerson(): void {
  vi.stubEnv('CI', '')
  for (const name of AGENT_ENV) vi.stubEnv(name, undefined)
}
