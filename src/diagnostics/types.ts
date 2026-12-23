import type { CapabilityName } from '../convex/core/capabilities'
import type { ConfirmChange } from '../cli/provider-fix'
import type { PreflightFinding } from './findings'

/**
 * One check of the diagnostics engine: what it is about, how it runs, and how
 * `doctor --fix` repairs what it finds. Each capability registers its own
 * (src/diagnostics/checks/), and `doctor`, `deploy`, the dev preflight, the
 * DevTools tab and the MCP server all render what the engine returns.
 */
export interface Check<Context = unknown> {
  /** Stable, `<capability>.<name>`. */
  id: string
  /** The capability whose findings it reports: the name `doctor --only` selects it by. */
  capability: CapabilityName
  /** Its findings, every one about {@link capability}. */
  run: (context: Context) => readonly PreflightFinding[] | Promise<readonly PreflightFinding[]>
  /** What `doctor --fix` runs for it; one repair may serve several checks, and runs once. */
  fix?: Repair | readonly Repair[]
}

/** What a repair hands to the checks that run after it, and whether it failed. */
export interface RepairOutcome {
  /** The deployment's env names after the repair wrote them: `null` when no deployment was reachable. */
  deployedNames?: string[] | null
  /** The repair failed: `doctor --fix` exits `1`. */
  failed?: boolean
}

/** What a repair may do, and how it says so. */
export interface RepairContext {
  rootDir: string
  prod: boolean
  /** Each progress line: stderr under `--json`. */
  print: (line: string) => void
  /** A person answers at this terminal: no TTY, CI or a coding agent means no. */
  interactive: boolean
  /** Whether to make a change the run did not spell out: asked at a terminal, implied by `--yes` or by no terminal. */
  confirm: ConfirmChange
  /** The capabilities the run covers. */
  wants: (capability: CapabilityName) => boolean
}

/** A repair: `doctor --fix`'s side of one or more checks. */
export interface Repair {
  /** What the progress line names. */
  name: string
  run: (context: RepairContext) => Promise<RepairOutcome | undefined>
}
