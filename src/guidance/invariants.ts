/**
 * The security guarantees of 0.7.0: what holds for every app the package
 * builds, each with the test files that hold it. The Guarantees page renders
 * this list (`pnpm docs:lookups`), so the page and the tests cite the same
 * ids. The page is written for an app developer: `statement` says what holds
 * and `protects` what it keeps from happening, both in plain words.
 *
 * The `security` Vitest project (`pnpm test:security`) holds the list to
 * itself (test/security/registry.test.ts): every guarantee names the test
 * files that hold it, or the pull request of the 0.7.0 plan that adds the
 * rest (`pending`), and none is pending once the release line is released
 * (website/shared/docs-version.ts). A guarantee a test holds only in part
 * names both. This module is not shipped: nothing the package builds
 * imports it, and only the docs lookups and the tests read it.
 */
export interface Invariant {
  /** `S1` to `S15`, stable once published: findings, tests and docs cite it. */
  id: InvariantId
  /** The group the page lists it under, one of `GROUPS`. */
  group: string
  /** What holds, in one sentence a developer who never read the code follows. */
  statement: string
  /** What it keeps from happening, in a few words. */
  protects: string
  /** The test files that hold it, from the repository root. */
  tests: readonly string[]
  /**
   * The pull request of the 0.7.0 plan that adds what the tests do not hold
   * yet (`B2c`, `C2`), while they hold it in part or not at all; absent once
   * `tests` holds the whole statement.
   */
  pending?: string
}

/** A guarantee's id. */
export type InvariantId = `S${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15}`

/** The groups the page lists the guarantees under, with how the tests hold each. */
export const GROUPS: readonly { name: string, held: string }[] = [
  { name: 'Functions and access', held: 'The tests read the deployed function list of the starter and of the package\'s component and fail on a function with no argument check, no return check or no access level. They then call each function as a member of another workspace, a former member, an administrator on a visit and someone who is not an administrator, and expect a refusal.' },
  { name: 'Webhooks', held: 'The tests send every provider\'s verifier tampered bodies, old timestamps, short secrets and oversized payloads, then deliver each event twice and expect the second delivery to change nothing.' },
  { name: 'Errors and links', held: 'The tests fail on any function or log line that passes a raw error message on, and on any provider link that is not https or opens without `noopener`.' },
  { name: 'Trust in input', held: 'The tests fail on a value the browser sends that sets a price, an entitlement or an identity, and check provider metadata against your customer records.' },
  { name: 'Defaults', held: 'The tests call the starter\'s functions with no option set and expect rate limits to apply, and search its public build output for secret names and key prefixes.' },
  { name: 'Code scanning', held: '`pnpm test:security` reports what the static analysis flags. Silencing a finding needs a written reason, and the count of silenced findings may only go down.' },
]

/** The suite that reads every public function of the scaffold, and what each carries. */
const FUNCTIONS = 'test/security/functions.test.ts'
/** The authorization probes: every public function, called as every kind of caller. */
const PROBES = 'test/convex-component/authorization-probes.test.ts'
/** The suite every billing provider's adapter runs (test/unit/billing-provider-*.test.ts). */
const PROVIDER_SUITE = 'test/unit/billing-provider-suite.ts'

export const INVARIANTS: readonly Invariant[] = [
  { id: 'S1', group: 'Functions and access', statement: 'Every public function checks its arguments before it runs.', protects: 'Malformed or hostile input reaching your data', tests: [FUNCTIONS] },
  { id: 'S2', group: 'Functions and access', statement: 'Every public function declares exactly what it returns, with a validator that is not `v.any()`.', protects: 'Sending out a field you did not mean to expose', tests: [FUNCTIONS, 'test/unit/packaged-policies.test.ts'], pending: 'B2c' },
  { id: 'S3', group: 'Functions and access', statement: 'Every public function has exactly one access level: `public`, `user`, `member`, `admin` or `internal`.', protects: 'A function nobody decided the access of', tests: [FUNCTIONS, PROBES, 'test/unit/packaged-policies.test.ts'], pending: 'B2c' },
  { id: 'S4', group: 'Functions and access', statement: 'A workspace function refuses a member of another workspace, a membership that has ended and an administrator on a visit, where its access level says so.', protects: 'One customer reading or changing another\'s data', tests: [PROBES, 'test/convex-component/authorization.test.ts'] },
  { id: 'S5', group: 'Functions and access', statement: 'One check decides who is an administrator, for every `admin` function and page.', protects: 'A route into the admin area that skips the check', tests: [FUNCTIONS, PROBES], pending: 'B2c' },
  { id: 'S6', group: 'Webhooks', statement: 'A webhook is verified before anything in it is read: the raw body is checked within a timestamp tolerance and with a secret of minimum length, and the endpoint answers 503 without a secret and 413 when the body is too large.', protects: 'Forged or tampered payment events', tests: ['test/security/webhook-routes.test.ts', 'test/security/webhook-routes-oversized.test.ts', 'test/unit/webhook-guard.test.ts', 'test/unit/property/webhook-signatures.test.ts', 'test/convex-component/billing-route.test.ts', PROVIDER_SUITE] },
  { id: 'S7', group: 'Webhooks', statement: 'A webhook that arrives twice is processed once: each delivery is claimed in one step before any of it runs, keyed by an id taken only from signed data, and a billing delivery is applied in that same step.', protects: 'Double credits or double emails from a retried delivery', tests: ['test/convex-component/billing-pipeline.test.ts', 'test/convex-component/webhooks.test.ts', 'test/unit/webhook-guard.test.ts', 'test/unit/property/webhook-signatures.test.ts', PROVIDER_SUITE] },
  { id: 'S8', group: 'Webhooks', statement: 'The record of deliveries already seen is kept for a limited time per provider, not capped by a row count.', protects: 'A burst of deliveries pushing real ones out of the record, so a replay runs again', tests: ['test/convex-component/webhooks.test.ts', 'test/convex-component/billing-pipeline.test.ts'] },
  { id: 'S9', group: 'Errors and links', statement: 'An internal error message never reaches a browser or the delivery log.', protects: 'Leaking stack traces, ids or provider details', tests: [PROVIDER_SUITE, 'test/unit/webhook-guard.test.ts', 'test/convex-component/billing-route.test.ts'] },
  { id: 'S10', group: 'Errors and links', statement: 'A link to a billing provider is always `https` and opens with `noopener`.', protects: 'A downgraded page, or an opened page that reaches back into yours', tests: ['test/unit/open-url.test.ts', 'test/nuxt/billing-links.test.ts'] },
  { id: 'S11', group: 'Trust in input', statement: 'Client-supplied values are hints only: none sets a price, an entitlement or an identity (the checkout IP is a Polar location hint).', protects: 'A customer choosing their own price, plan or account from the browser', tests: [PROBES] },
  { id: 'S15', group: 'Trust in input', statement: 'A provider\'s metadata is checked against your customer records before it is trusted.', protects: 'A forged or mismatched event crediting the wrong customer', tests: ['test/convex-component/billing-pipeline.test.ts', 'test/unit/billing-apply.test.ts', PROVIDER_SUITE] },
  { id: 'S12', group: 'Defaults', statement: 'Rate limits are on by default, for every function that takes a limit.', protects: 'Sign-in code spam and scripted abuse of your endpoints', tests: [FUNCTIONS, 'test/unit/packaged-policies.test.ts'], pending: 'B2c' },
  { id: 'S13', group: 'Defaults', statement: 'The starter\'s public output names no secret and no key prefix.', protects: 'A secret or key leaking into pages anyone can download', tests: ['test/e2e/starter.test.ts', 'test/unit/public-secrets.test.ts'] },
  { id: 'S14', group: 'Code scanning', statement: 'Silenced `security-sink` warnings only go down: their count stays at or under the ceiling in `budgets.json`.', protects: 'Risky code hidden behind a silenced warning', tests: ['test/docs/budgets.test.ts'] },
]

/** `Tested` once the tests hold the whole guarantee, `Planned for 0.7.0` while a pull request still has to add some of it. */
export function invariantStatus({ tests, pending }: Pick<Invariant, 'tests' | 'pending'>): 'Tested' | 'Planned for 0.7.0' {
  return tests.length > 0 && pending === undefined ? 'Tested' : 'Planned for 0.7.0'
}
