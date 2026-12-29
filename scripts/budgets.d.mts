/** One budget's quantities (bytes, files, pages, words, suppressions), or a group of them by name: a docs tab, a page type. */
export interface Measurement {
  [quantity: string]: number | Measurement
}

/** The tarball's and the install's: bytes, and files where they count. */
export interface Size {
  bytes: number
  /** Left out where only bytes count (the starter's entry). */
  files?: number
}

export interface Budget {
  measured: Measurement
  ceiling: Measurement
}

/** budgets.json, parsed. */
export declare function readBudgets(): Record<string, Budget>

/** Pages and words per docs tab, by the tab's name without its number. */
export declare function measureDocs(dir?: string): Record<string, { pages: number, words: number }>

/** The `fallow-ignore-… security-sinks` suppressions in the files git tracks. */
export declare function countSuppressions(): { suppressions: number }

/** Bytes and files under a directory, every regular file counted. */
export declare function measure(dir: string): Size

/** The ceiling for a measurement: bytes and words 5% up to three significant figures, files and pages 5% up to a whole one, suppressions where they are; per member of a group. */
export declare function ceilingFor<M extends Measurement>(measured: M): M

/** One message per limit a measurement goes over, or has none; empty when it fits the ceiling. */
export declare function overBudget(measured: Measurement, ceiling: Measurement | undefined, at?: string): string[]

/** Bytes and files of an installed `node_modules`, the installer's own bookkeeping (`.package-lock.json`, `.bin`) left out. */
export declare function measureInstalled(nodeModules: string): Size

/** The JavaScript a built Nuxt app's every page loads before it runs, gzipped. */
export declare function measureClientEntry(app: string): Promise<{ bytes: number }>
