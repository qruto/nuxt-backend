// Where Panels' own pages live, in one place: the links the backend writes
// (the inbox notification, the ready email, a report in the admin console,
// a share link) and where sign-in lands (nuxt.config.ts) read them here.
// The pages navigate by route name, so app/ names no path at all.
export const routes = {
  /** The strips page, where sign-in lands. */
  strips: '/strips',
  /** One strip. */
  strip: (id: string) => `/strips/${id}`,
  /** The public page of a share link: `share` + `/` + the token. */
  share: '/s',
  /** The first run (app/pages/welcome.vue), in place of the packaged page at the same path. */
  welcome: '/welcome',
}
