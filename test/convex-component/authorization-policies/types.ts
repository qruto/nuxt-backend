// What a policy says: who a public function is for, and what it refuses
// (index.ts names every function's).

/**
 * Who a function is for, from the widest to the narrowest:
 * - `public`: anyone, signed in or not;
 * - `authed`: any signed-in account, acting on its own;
 * - `member`: a member of the active workspace, read fresh, not from the token;
 * - `manage`: a member whose role lets them do it: the workspace's billing, its people, its roles, its trail;
 * - `admin`: the app-wide admin role, read fresh.
 */
export type Access = 'public' | 'authed' | 'member' | 'manage' | 'admin'

/**
 * Inputs only the server may choose, refused even from the principal:
 * - `catalog`: products, packs and plans from the app's billing catalog, nothing else;
 * - `redirect`: redirect and return URLs on the site (`SITE_URL`) or a trusted origin;
 * - `metadata`: no metadata key the package itself writes and reads back;
 * - `trial`: trials are the server's to grant;
 * - `discount`: a catalog discount without a code is the server's to apply:
 *   a client names only a public promotion;
 * - `consent`: a digital-content consent the buyer did not give.
 */
export type InputRule = 'catalog' | 'redirect' | 'metadata' | 'trial' | 'discount' | 'consent'

export interface Policy {
  access: Access
  /**
   * It acts on an id the caller passes, and the id must be the caller's:
   * anyone else's is refused, whatever `access` lets them do otherwise.
   * `'provider'` when ownership is told only by the billing provider's own
   * record, which the probes never reach (every provider request is
   * refused): the unit tests hold that one.
   */
  owned?: true | 'provider'
  /** A session an admin opened by impersonating the principal. Default `'allowed'`. */
  impersonation?: 'allowed' | 'refused'
  inputs?: readonly InputRule[]
  /**
   * It takes a recent sign-in (its row of the sensitive-action table names a
   * window): a session signed in before it is refused as
   * `reauthentication_required`.
   */
  recentSignIn?: true
  /** What looks like a hole and is the design, with the reason. */
  byDesign?: string
}
