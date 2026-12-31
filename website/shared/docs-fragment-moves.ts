// Where the sections of the last release's docs went, by their old anchor.
// Apart from shared/docs-routes.ts, which the search imports on every page, so
// plugins/docs-fragments.client.ts loads it only for a URL with a fragment.
// test/docs/docs-structure.test.ts holds every entry to a live heading.

export const DOCS_FRAGMENT_MOVES: Record<string, string> = {
  '/docs/start/installation#using-strict-pnpm': '/docs/start/installation#what-pnpm-may-ask',
  '/docs/start/templates#try-the-demo': '/docs/start/playground',
  '/docs/start/templates#what-the-demo-refuses': '/docs/start/playground',
  '/docs/start/agents/docs-for-agents#limits': '/docs/start/agents/docs-for-agents#request-limits',
  '/docs/start/concepts/how-it-works#one-backend-component-beside-the-official-ones': '/docs/start/concepts/how-it-works#one-backend-component',
  '/docs/start/tutorial/sign-in#suggest-a-few-ideas': '/docs/start/tutorial/sign-in#make-the-tables',
  '/docs/start/tutorial/deploy#add-the-rules-of-a-demo': '/docs/start/tutorial/deploy#take-the-finished-files',
  '/docs/start/tutorial/deploy#draw-the-suggested-ideas': '/docs/start/tutorial/deploy#become-the-administrator',
  '/docs/build/auth/sign-in#limits': '/docs/build/auth/sign-in#limits-on-codes-and-attempts',
  '/docs/build/billing/subscriptions/orders#usage': '/docs/build/billing/subscriptions/orders#show-credit-usage',
  '/docs/build/email/sending#options': '/docs/build/email/sending#message-options',
  '/docs/build/data/read-write/presence#limits': '/docs/build/data/read-write/presence#room-limits',
  '/docs/build/data/retention#options': '/docs/build/data/retention#retention-options',
  '/docs/build/data/jobs/migrations#the-packages-own-migrations': '/docs/operate/releases/upgrade#before-10',
  '/docs/reference/cli#upgrade': '/docs/operate/releases/upgrade',
}
