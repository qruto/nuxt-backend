/**
 * The rename map: the public names a release renamed, reshaped or removed,
 * each tied to the Upgrade page section that explains it. Every API-shaped
 * name the page's Gone columns list (a composable, a component, a factory,
 * a type, a constant) that the package no longer has is in here. Coding
 * agents read it as `skills/nuxt-backend/references/renames.json` and
 * `skills/nuxt-backend-upgrade/references/upgrade.md`, which `pnpm generate`
 * writes from this list, so an agent that remembers an old name finds the
 * new one in the installed package.
 *
 * The entries live in fragments, a folder per release and a file per domain
 * (`0.7/billing.ts`, `0.7/auth.ts`, `0.7/client.ts`, `0.7/cli.ts`, `0.7/mcp.ts`,
 * `0.7/config.ts`, `0.7/env.ts`, `0.7/data.ts`, `0.7/labels.ts`), each a `readonly Rename[]`,
 * with the release's section headings in its `sections.ts`. This file
 * composes them into {@link RENAMES}, and `map.ts` has the shape
 * `renames.json` holds them in.
 *
 * It is reference data. `nuxt-backend upgrade` rewrites none of an app's
 * code (it repairs the scaffold and runs the package's data migrations), so
 * the edit is the reader's; {@link Rename.auto} marks the ones that are a
 * plain find and replace.
 *
 * While the Upgrade page lists a section, it has entries here:
 * test/docs/agent-guidance.test.ts fails while a section has none, while an
 * entry names something its section does not, and while a Gone column lists
 * a removed API name no entry carries. Older releases' entries left with
 * their sections, which the page keeps as headings that link the page as a
 * release tag published it: the previews of `main` before 0.2.0 at v0.2.1
 * ({@link PREVIEW_UPGRADE_PAGE}), and 0.3.0 to 0.6.0 at v0.6.0
 * ({@link ARCHIVED_UPGRADE_PAGE}), whose `renames.json` still holds them.
 */
import { AUTH_DRAFT, AUTH_RENAMES } from './0.7/auth'
import { BILLING_ADDED, BILLING_DRAFT, BILLING_RENAMES } from './0.7/billing'
import { CLI_ADDED, CLI_RENAMES } from './0.7/cli'
import { CLIENT_ADDED, CLIENT_RENAMES } from './0.7/client'
import { CONFIG_DRAFT, CONFIG_RENAMES, MODULE_RENAMES } from './0.7/config'
import { DATA_DRAFT, DATA_RENAMES } from './0.7/data'
import { ENV_DRAFT, ENV_RENAMES } from './0.7/env'
import { LABEL_RENAMES } from './0.7/labels'
import { MCP_RENAMES } from './0.7/mcp'
import * as SECTIONS from './0.7/sections'
import { SAFETY_RENAMES } from './0.7/safety'

/**
 * What happened to a name: `renamed`, the same thing under a new name;
 * `reshaped`, the same name called or read differently, `to` showing the new
 * shape; `removed`, gone, `to` naming what to use instead, or null when
 * nothing takes its place.
 */
export type RenameChange = 'renamed' | 'reshaped' | 'removed'

/**
 * What kind of name an entry moves, which says where in an app it is
 * written: an `import` path, an `export` of one, a `composable`, a
 * `component`, a backend `function`, an `option` (of the module, a setup
 * factory or a call), an `env` variable, a `cli` command or flag, a `file`
 * of the scaffold, a `table` of the backend's schema, a `dependency`'s
 * version range, a `label` key of the packaged copy (app config's
 * `backend.labels`, a locale's `backend.*` messages), or a `tool` of the
 * developer MCP server, as an agent's permission list names it.
 */
export type RenameKind = 'import' | 'export' | 'composable' | 'component' | 'function' | 'option' | 'env' | 'cli' | 'file' | 'table' | 'dependency' | 'label' | 'tool'

/**
 * One entry of the rename map. `release`, `kind`, `scope`, `match` and
 * `auto` are optional while the entries are being given them, and become
 * required once every entry has them.
 */
export interface Rename {
  /** The release that made the change, such as `0.7.0`: an app meets it when it moves past the version before. */
  release?: string
  /** What kind of name it is, {@link RenameKind}. */
  kind?: RenameKind
  /** The old name or call, exactly as the Upgrade page spells it. */
  from: string
  /** The new name or call, as the Upgrade page spells it; null when nothing replaces it. */
  to: string | null
  change: RenameChange
  /**
   * The heading of the Upgrade page section that explains it, without the
   * `## `: the guide, linked by its anchor ({@link sectionUrl}).
   */
  section: string
  /** What else changes, when the new name is not a drop-in replacement. */
  note?: string
  /**
   * Where in an app the old name can be written, as globs from the app's
   * root (`app/**\/*.vue`, `backend/*.ts`, `nuxt.config.ts`): the files
   * {@link Rename.match} is searched in.
   */
  scope?: readonly string[]
  /**
   * The source of a regular expression that finds each use of the old name
   * in the {@link Rename.scope} files. A string rather than a `RegExp`, so
   * the entry stays data in `renames.json`.
   */
  match?: string
  /**
   * Whether the edit is mechanical: each {@link Rename.match} becomes
   * {@link Rename.to}, and nothing else changes, so it can be made without
   * reading the section. Absent or false: read the section first.
   */
  auto?: boolean
}

/** The Upgrade page, which explains every entry in one of its sections. */
export const UPGRADE_PAGE = 'https://nuxt-backend.dev/docs/operate/releases/upgrade'

/** The Upgrade page as 0.2.1 published it: every change between the previews of `main`, before 0.2.0. */
export const PREVIEW_UPGRADE_PAGE = 'https://github.com/qruto/nuxt-backend/blob/v0.2.1/website/content/docs/05.ship/6.releases/4.upgrade.md'

/** The Upgrade page as 0.6.0 published it: every change from 0.3.0 to 0.6.0, before 0.7.0. */
export const ARCHIVED_UPGRADE_PAGE = 'https://github.com/qruto/nuxt-backend/blob/v0.6.0/website/content/docs/05.ship/6.releases/4.upgrade.md'

/** A heading's anchor on the docs site: lowercase words joined by `-`, punctuation and code ticks dropped, `_` kept. */
export function headingAnchor(heading: string): string {
  return heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s+/g, '-')
}

/** The link to the Upgrade page section a heading names. */
export function sectionUrl(section: string): string {
  return `${UPGRADE_PAGE}#${headingAnchor(section)}`
}

/**
 * 0.7.0's sections in the order of the Upgrade page, newest first, whichever
 * fragment an entry is in (test/docs/agent-guidance.test.ts checks it).
 */
const ORDER_0_7: readonly string[] = [
  SECTIONS.CONVEX_FLOOR,
  SECTIONS.WIRING,
  SECTIONS.IMPORT_PATHS,
  SECTIONS.NAMES,
  SECTIONS.BILLING_PIPELINE,
  SECTIONS.FUNCTION_NAMES,
  SECTIONS.COMPOSABLE_SHAPE,
  SECTIONS.COMPONENT_EVENTS,
  SECTIONS.SAFETY_CHECKS,
  SECTIONS.DOCTOR_ABSORBS_STATUS,
  SECTIONS.MODULE_DROPS_AUTH,
  SECTIONS.SITE_URL_VARIABLE,
]

/** A release's entries, section by section in the page's order, each section's as the fragments list them. */
function inPageOrder(order: readonly string[], entries: readonly Rename[]): Rename[] {
  return [...entries].sort((left, right) => order.indexOf(left.section) - order.indexOf(right.section))
}

/** Every rename, newest release first, and a release's sections in the order of the Upgrade page. */
export const RENAMES: readonly Rename[] = inPageOrder(ORDER_0_7, [
  ...CONFIG_RENAMES,
  ...DATA_RENAMES,
  ...BILLING_RENAMES,
  ...AUTH_RENAMES,
  ...CLIENT_RENAMES,
  ...SAFETY_RENAMES,
  ...CLI_RENAMES,
  ...MCP_RENAMES,
  ...MODULE_RENAMES,
  ...ENV_RENAMES,
  ...LABEL_RENAMES,
])

/**
 * A name the 0.7.0 spec adds with nothing before it, so no rename carries
 * it: a table, a command, a helper. The spec pages name it; a lane that
 * builds it deletes the entry.
 */
export interface Addition {
  release: string
  kind: RenameKind
  /** The name, as the spec pages spell it. */
  name: string
  /** The Upgrade page section that introduces it. */
  section: string
  note: string
}

/**
 * The draft of 0.7.0's rename map: every name of the 0.6.0 surface
 * (test/fixtures/upgrade/0.6.0/surface.json) the spec renames, reshapes or
 * removes, ahead of the code. Nothing ships it: `pnpm generate` writes
 * {@link RENAMES} alone into the skills. The lane that lands a change moves
 * its entries up into the fragment's landed list, where
 * test/docs/agent-guidance.test.ts holds each to its section's text. Until
 * then test/unit/upgrade-draft.test.ts holds the draft to the set
 * difference between the 0.6.0 surface and
 * test/fixtures/upgrade/0.7.0/surface.next.json.
 */
export const DRAFT_RENAMES: readonly Rename[] = [
  ...CONFIG_DRAFT,
  ...AUTH_DRAFT,
  ...BILLING_DRAFT,
  ...DATA_DRAFT,
  ...ENV_DRAFT,
]

/** The names the draft adds with nothing before them, {@link Addition}. */
export const DRAFT_ADDITIONS: readonly Addition[] = [...BILLING_ADDED, ...CLIENT_ADDED, ...CLI_ADDED]
