/** templates/panels, where Panels is edited. */
export declare const SOURCE: string
/** The docs site, which serves Panels under {@link BASE}. */
export declare const TARGET: string
/** Where the site mounts Panels' pages. */
export declare const BASE: string
/** The line of backend/routes.ts the site's copy rewrites to {@link BASE}. */
export declare const BASE_LINE: string
/** Template files moved on the way: template-relative → site-relative. */
export declare const RENAMED: Readonly<Record<string, string>>
/** Template files never copied. */
export declare const TEMPLATE_ONLY: readonly RegExp[]
/** Site files the sync never writes nor removes. */
export declare const OWNED: readonly RegExp[]
/** A template file's site-relative path, or `null` when it is not copied. */
export declare function targetOf(file: string): string | null
/** The site's backend/routes.ts from the template's: `base` set to {@link BASE}. */
export declare function mountRoutes(text: string): string
/** The components the site mounts beside Panels' own. */
export declare const SITE_MOUNTS: readonly { local: string, from: string }[]
/** The site's backend/convex.config.ts from the template's: {@link SITE_MOUNTS} imported and mounted too. */
export declare function mountSiteComponents(text: string): string
/** The line the site's backend/jobs.ts has beside the template's: the try kit's prepared models. */
export declare const SITE_MODELS: string
/** The site's backend/jobs.ts from the template's: {@link SITE_MODELS} after its last import. */
export declare function addTryModels(text: string): string
/** What the site's backend/backend.ts adds to its account's data sources: the docs demos' counters. */
export declare const SITE_SOURCE: string
/** The rate limit the site's backend/backend.ts adds: how many votes one idea takes. */
export declare const SITE_LIMIT: string
/** The site's backend/backend.ts from the template's: {@link SITE_LIMIT}, and {@link SITE_SOURCE} first among its account's sources. */
export declare function addSiteKeys(text: string): string
/** What the site's backend/billing.catalog.ts adds, each after a line of the template's: how many notes a plan keeps. */
export declare const SITE_QUOTAS: readonly { after: string, line: string }[]
/** The site's backend/billing.catalog.ts from the template's: {@link SITE_QUOTAS} added. */
export declare function addNotesQuota(text: string): string
/** What the site's backend/http.ts imports beside the template's: the writers' room's stream. */
export declare const SITE_STREAM: string
/** The site's backend/http.ts from the template's: {@link SITE_STREAM} added, its `managed` line dropped. */
export declare function addStream(text: string): string
/** What the menu of the site's layouts/panels.vue links to beside the template's pages. */
export declare const SITE_LINK: string
/** The site's layouts/panels.vue from the template's default layout: {@link SITE_LINK} after its menu's first link. */
export declare function addRoomLink(text: string): string
/** Every synced site path → the content it must have. */
export declare function expected(): Map<string, string>
/** How the site differs from the template: missing, changed and stale files. */
export declare function drift(): { missing: string[], changed: string[], stale: string[] }
