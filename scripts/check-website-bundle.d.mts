/** Code no page may load, by a string its chunk always carries. */
export declare const UNWANTED: ReadonlyArray<{ what: string, marker: string }>

/** The kinds of page, each held to its own ceiling: the home page, a docs page. */
export declare const PAGE_TYPES: ReadonlyArray<'home' | 'docs'>

/** A checked page's type. */
export declare function pageType(result: { route: string }): 'home' | 'docs'

/** The most initial JavaScript, gzipped, a page of each type may ship (budgets.json's `website` budget). */
export declare const CEILINGS: Record<'home' | 'docs', number>

/** The chunks a script imports statically: `import "./x.js"` and `from "./x.js"`, never `import("./x.js")`. */
export declare function staticImports(code: string): string[]

/** The module scripts a page names: its entry and its modulepreload links, never a prefetch. */
export declare function pageScripts(html: string): string[]

/** The chunks a script imports on demand: `import("./x.js")`, in any quotes the minifier picks. */
export declare function dynamicImports(code: string): string[]

/** The page's entry scripts. */
export declare function pageEntries(html: string): string[]

/** The scripts a page prefetches while idle. */
export declare function pagePrefetches(html: string): string[]

/** A redirect Nitro prerendered for a route rule: a refresh and no script, so no app to load. */
export declare function isRedirect(html: string): boolean

/** The built chunks of one build, each read, gzipped and followed once. */
export interface ChunkStore {
  read: (chunk: string) => string
  gzipped: (chunk: string) => number
  exists: (chunk: string) => boolean
  /** The chunks given and everything they import statically. */
  closure: (chunks: string[]) => Set<string>
  /** The unwanted code a chunk holds itself. */
  carries: (chunk: string) => Array<{ what: string, marker: string }>
}

/** The built chunks in `dir`. */
export declare function chunkStore(dir: string): ChunkStore

/** One failure: the page and what it loads that it must not. */
export interface PageFailure {
  route: string
  message: string
}

/** What a prerendered page loads that it must not, and when. */
export declare function checkPage(route: string, html: string, store: ChunkStore): { route: string, bytes: number, failures: PageFailure[] }

/** One line per distinct failure, with the pages it happens on. */
export declare function formatFailures(failures: PageFailure[]): string[]

/** One page's result, as checkPage returns it. */
export type PageResult = ReturnType<typeof checkPage>

/**
 * Every prerendered page under `dir` (a built site's public folder), checked:
 * the home page and the docs, with the heaviest page of each type and every
 * failure, the ceilings' included.
 */
export declare function checkSite(dir: string): {
  results: PageResult[]
  heaviest: Record<'home' | 'docs', { route: string, bytes: number }>
  failures: PageFailure[]
}

/** What budgets.json's `website` budget measures: each page type's heaviest initial JavaScript, gzipped. */
export declare function siteBytes(results: PageResult[]): Record<'home' | 'docs', { bytes: number }>
