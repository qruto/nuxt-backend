/** What the registry knows about one finding id, apart from its group. */
export interface FindingEntry {
  /** The label the CLI and the DevTools panel print. */
  title: string
  /**
   * `'fail'`: a `warn` of this finding is a failure under `doctor --prod`, a
   * degradation a live product can't run with.
   */
  prod?: 'fail'
  /** `doctor --fix` acts on its cause: restores a file, or pushes env. */
  fixable?: boolean
}

/** One group's findings, by id. */
export type FindingEntries = Readonly<Record<string, FindingEntry>>
