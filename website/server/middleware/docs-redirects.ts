import { defineEventHandler, sendRedirect } from 'h3'
import { docsRedirect } from '../../shared/docs-routes'

// Every route the docs moved, aliased or shortened, with both of its
// Markdown twins (`<from>.md`, `/raw<from>.md`), one hop to its target, with
// or without a slash at its end. Route rules would do, but Nuxt compiles every route
// rule into each page's JavaScript too, and only a request from outside
// names an old route: the docs link to live ones. A redirect keeps the
// request's query and the target's fragment, which
// plugins/docs-fragments.client.ts finishes.

export default defineEventHandler((event) => {
  const redirect = docsRedirect(event.path)
  if (redirect) return sendRedirect(event, redirect.to, redirect.statusCode)
})
