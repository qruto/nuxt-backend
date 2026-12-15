/** What `check-website-browser.mjs` reads from a page. */
export interface PageState { started: boolean, error?: string, blocked: string[], policy?: string }
export declare function pageFailures(where: string, state: PageState): string[]
