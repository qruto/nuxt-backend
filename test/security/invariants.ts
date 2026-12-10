/**
 * The security guarantees of 0.7.0: what holds for every app the package
 * builds, each with the test files that hold it. The Guarantees page renders
 * this list (`pnpm docs:lookups`), so the page and the tests cite the same
 * ids. The page is written for an app developer: `statement` says what holds
 * and `protects` what it keeps from happening, both in plain words.
 *
 * `tests` stays empty until the `security` Vitest project lands (lane S1 of
 * the 0.7.0 plan): it adds the test files, and from then on a guarantee
 * with no test fails it. This file is not shipped: the package's `files`
 * leave `test/` out.
 */
export interface Invariant {
  /** `S1` to `S15`, stable once published: findings, tests and docs cite it. */
  id: string
  /** The group the page lists it under, one of `GROUPS`. */
  group: string
  /** What holds, in one sentence a developer who never read the code follows. */
  statement: string
  /** What it keeps from happening, in a few words. */
  protects: string
  /** The test files that hold it, from the repository root. */
  tests: readonly string[]
}

/** The groups the page lists the guarantees under, with how the tests hold each. */
export const GROUPS: readonly { name: string, held: string }[] = [
  { name: 'Functions and access', held: 'The tests read the deployed function list of the starter and of the package\'s component and fail on a function with no argument check, no return check or no access level. They then call each function as a member of another workspace, a former member, an administrator on a visit and someone who is not an administrator, and expect a refusal.' },
  { name: 'Webhooks', held: 'The tests send every provider\'s verifier tampered bodies, old timestamps, short secrets and oversized payloads, then deliver each event twice and expect the second delivery to change nothing.' },
  { name: 'Errors and links', held: 'The tests fail on any function or log line that passes a raw error message on, and on any provider link that is not https or opens without `noopener`.' },
  { name: 'Trust in input', held: 'The tests fail on a value the browser sends that sets a price, an entitlement or an identity, and check provider metadata against your customer records.' },
  { name: 'Defaults', held: 'The tests call the starter\'s functions with no option set and expect rate limits to apply, and search its public build output for secret names and key prefixes.' },
  { name: 'Code scanning', held: '`pnpm test:security` reports what the static analysis flags. Silencing a finding needs a written reason, and the count of silenced findings may only go down.' },
]

export const INVARIANTS: readonly Invariant[] = [
  { id: 'S1', group: 'Functions and access', statement: 'Every public function checks its arguments before it runs.', protects: 'Malformed or hostile input reaching your data', tests: [] },
  { id: 'S2', group: 'Functions and access', statement: 'Every public function declares exactly what it returns, with a validator that is not `v.any()`.', protects: 'Sending out a field you did not mean to expose', tests: [] },
  { id: 'S3', group: 'Functions and access', statement: 'Every public function has exactly one access level: `public`, `user`, `member`, `admin` or `internal`.', protects: 'A function nobody decided the access of', tests: [] },
  { id: 'S4', group: 'Functions and access', statement: 'A workspace function refuses a member of another workspace, a membership that has ended and an administrator on a visit, where its access level says so.', protects: 'One customer reading or changing another\'s data', tests: [] },
  { id: 'S5', group: 'Functions and access', statement: 'One check decides who is an administrator, for every `admin` function and page.', protects: 'A route into the admin area that skips the check', tests: [] },
  { id: 'S6', group: 'Webhooks', statement: 'A webhook is verified before anything in it is read: the raw body is checked within a timestamp tolerance and with a secret of minimum length, and the endpoint answers 503 without a secret and 413 when the body is too large.', protects: 'Forged or tampered payment events', tests: [] },
  { id: 'S7', group: 'Webhooks', statement: 'A webhook that arrives twice is processed once: each delivery is claimed and run in one step, keyed by an id taken only from signed data.', protects: 'Double credits or double emails from a retried delivery', tests: [] },
  { id: 'S8', group: 'Webhooks', statement: 'The record of deliveries already seen is kept for a limited time per provider, not capped by a row count.', protects: 'A burst of deliveries pushing real ones out of the record, so a replay runs again', tests: [] },
  { id: 'S9', group: 'Errors and links', statement: 'An internal error message never reaches a browser or the delivery log.', protects: 'Leaking stack traces, ids or provider details', tests: [] },
  { id: 'S10', group: 'Errors and links', statement: 'A link to a billing provider is always `https` and opens with `noopener`.', protects: 'A downgraded page, or an opened page that reaches back into yours', tests: [] },
  { id: 'S11', group: 'Trust in input', statement: 'Client-supplied values are hints only: none sets a price, an entitlement or an identity (the checkout IP is a Polar location hint).', protects: 'A customer choosing their own price, plan or account from the browser', tests: [] },
  { id: 'S15', group: 'Trust in input', statement: 'A provider\'s metadata is checked against your customer records before it is trusted.', protects: 'A forged or mismatched event crediting the wrong customer', tests: [] },
  { id: 'S12', group: 'Defaults', statement: 'Rate limits are on by default, for every function that takes a limit.', protects: 'Sign-in code spam and scripted abuse of your endpoints', tests: [] },
  { id: 'S13', group: 'Defaults', statement: 'The starter\'s public output names no secret and no key prefix.', protects: 'A secret or key leaking into pages anyone can download', tests: [] },
  { id: 'S14', group: 'Code scanning', statement: 'Silenced `security-sink` warnings only go down: their count stays at or under the ceiling in `budgets.json`.', protects: 'Risky code hidden behind a silenced warning', tests: [] },
]

/** `Tested` once a test holds the guarantee, `Planned for 0.7.0` until then. */
export function invariantStatus({ tests }: Pick<Invariant, 'tests'>): 'Tested' | 'Planned for 0.7.0' {
  return tests.length > 0 ? 'Tested' : 'Planned for 0.7.0'
}
