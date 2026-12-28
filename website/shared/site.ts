/**
 * What the site says it is, once. nuxt.config.ts reads it for the site
 * config and llms.txt; app.config.ts, the web manifest and the homepage's
 * frontmatter repeat it, and test/docs/homepage.test.ts keeps them equal.
 */
export const SITE = {
  name: 'Nuxt backend',
  /** Where the site is served; a deploy may set NUXT_SITE_URL instead (nuxt.config.ts). */
  url: 'https://nuxt-backend.dev',
  /** The homepage's heading: the hero says it in two lines. */
  title: 'The backend, machined for Nuxt.',
  /**
   * The homepage's title in search results and tabs, where Docus appends
   * ` · Nuxt backend`: what the package does and what it runs on, without
   * repeating the name the template adds.
   */
  seoTitle: 'Auth, billing, email and AI for Nuxt apps on Convex',
  /** What the package brings, then what it is: the names at the hero's foot. */
  names: ['Sign-in', 'Workspaces', 'Plans and credits', 'Email', 'AI jobs', 'Files', 'Admin console', 'One Nuxt module', 'One Convex component', 'One API'],
  /** The same as a paragraph, which the homepage's Markdown for agents opens with. */
  lead: 'Sign-in, workspaces, plans and credits, email, AI jobs, files and an admin console for your client app. One Nuxt module, one Convex component, one API.',
  /**
   * The closing plate's send-off, a line at a time (components/home/ClosingCta.vue),
   * which the homepage's Markdown for agents closes with too. A word joiner
   * keeps `nuxt-backend` whole where a phone wraps the title.
   */
  closing: ['Install the module.', 'Run nuxt-\u2060backend dev. Ship.'],
  /** The install line the hero and the closing show: the Quickstart's first command. */
  install: 'npx nuxt module add nuxt-backend',
  description: 'The all-in-one backend for client apps on Nuxt and Convex — sign-in with codes and passkeys, workspaces, plans and credits, email and notifications, AI jobs, files and an admin console, from one package.',
} as const
