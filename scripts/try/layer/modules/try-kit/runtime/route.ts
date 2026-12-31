/** Where the dev server takes review notes: a route of its own, never under an app's. */
export const NOTES_ROUTE = '/__review/notes'

/** Where the dev server answers with the sign-in code of one of the sample's people. */
export const CODE_ROUTE = '/__review/code'

/** The people a click signs in as, by key: the three roles a page is looked at in. */
export const ONE_CLICK = ['owner', 'member', 'admin'] as const
