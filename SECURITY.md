# Security Policy

This file says how to report a vulnerability in the package, and how the repository is checked. To secure an app you build with it, read the [security guide](https://nuxt-backend.dev/docs/ship/security) and the [launch checklist](https://nuxt-backend.dev/docs/ship/checklist).

## Supported Versions

Only the latest release of `nuxt-backend` receives security fixes.

| Version | Supported |
| ------- | --------- |
| latest  | ✓         |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.**

Use GitHub's private vulnerability reporting instead:

**[→ Report a vulnerability](https://github.com/qruto/nuxt-backend/security/advisories/new)**

This opens a private draft advisory that only you and the maintainers see. The report, the fix and the credit all stay in one place.

If you cannot use GitHub for any reason, email **razum@qruto.to** with the subject line
`[nuxt-backend] Security Vulnerability`.

The same contacts are published for scanners and researchers' tooling at
[`nuxt-backend.dev/.well-known/security.txt`](https://nuxt-backend.dev/.well-known/security.txt)
([RFC 9116](https://www.rfc-editor.org/rfc/rfc9116)). Its source is
`website/public/.well-known/security.txt`. The RFC says a file past its `Expires` date is not to
be trusted, so the date is set a year out and renewed with the release that follows it.

### What to include

- A description of the vulnerability and its potential impact
- The affected version, and which part of the package is involved (module setup, a runtime
  composable or component, a server route, the Convex `backend` component — auth, billing,
  email, gifts —, the generated CSP, …)
- Steps to reproduce — proof-of-concept code or a minimal reproduction repository if possible
- Any suggested mitigations

### What happens next

1. **Acknowledgement within 48 hours** in the advisory thread (or by email if you reported that way).
2. We confirm the report, assess severity, and agree a fix timeline with you — targeting **7 days**
   for critical issues.
3. The fix is developed in the advisory's private fork, released, and the advisory is published
   through the [GitHub Advisory Database](https://github.com/advisories), which propagates it to
   `npm audit`, Dependabot, and other consumers of the package.
4. A CVE is requested through GitHub where the issue warrants one, and you are credited in the
   published advisory unless you ask to stay anonymous.

We follow [coordinated disclosure](https://en.wikipedia.org/wiki/Coordinated_vulnerability_disclosure):
we ask that you give us reasonable time to patch and publish before disclosing publicly.

## Scope

In scope is code shipped by this package — module setup, runtime composables and components
(including the auth UI), Nitro server handlers, the Convex `backend` component (authentication,
billing, email, gifts and invitations), the Convex integrations it wires up, and the CSP
configuration this module generates.

Vulnerabilities in the upstream projects the package integrates with —
[`nuxt-convex-module`](https://github.com/qruto/nuxt-convex-module) (the Convex/Nuxt foundation this
package builds on), [Convex](https://github.com/convex),
[Better Auth](https://github.com/better-auth/better-auth), Polar, Resend, Vercel BotID or Cloudflare
Turnstile — belong in *their*
security process, not here. Report them to that project directly. If you are unsure which side a
finding lands on, report it here and we will route it.

## How this repository is checked

These are the gates a change passes before it can reach a release.

### Static analysis in CI

[`fallow security`](https://docs.fallow.tools) runs as its own step in the `static` job and in the `pre-push` hook, since fallow keeps security findings out of its other runs. It looks for 44 kinds of risky code, such as injection, server-side request forgery, path traversal and weak crypto, in the whole repository. The build fails on any candidate.

A candidate is a question, not a proof. One confirmed harmless carries a dated reason beside the code, `// fallow-ignore-next-line security-sink -- <why>`, so the reason is reviewed with it. Their number may only go down: `budgets.json` holds the ceiling. `git grep "fallow-ignore-next-line security-sink"` lists them.

`hardcoded-secret` and `secret-to-network` stay off on purpose: naming them in `security.categories.include` would drop the other 44. GitHub's secret scanning does that job.

### Property tests

The code that decides what is authentic is tested with generated inputs, with [fast-check](https://fast-check.dev) in `test/unit/property/`:

- **Webhook signatures.** A delivery signed with any accepted secret verifies. One with a changed body, another secret, a moved message id, a secret too short or a time outside the five-minute window never does. No input makes the check throw.
- **One-time codes.** The stored value is the HMAC-SHA-256 of the code under `AUTH_SECRET`, checked against Node's own.
- **Bot-check proofs.** A proof passes only for its own method, path, deployment and address, within its minute. Changing any of them, or one character of the signature, breaks it.
- **Workspace slugs, the billing catalog's checks and the label formatter**, which read text that people type.

### Deeper review with deepsec

`fallow security` is the fast deterministic pass. [deepsec](https://github.com/vercel-labs/deepsec)
is the thorough one: a free regex scan, then an AI stage that reads each candidate in context, then
a revalidation stage. The free scan runs before every release; the AI stages when a candidate needs
a judgement call rather than a glance, or after touching a request handler (the webhook routes, the
auth proxy):

```bash
cd .deepsec
pnpm deepsec scan                          # free, regex only — part of the release checklist
pnpm deepsec process    --concurrency 5    # the AI stage
pnpm deepsec revalidate --concurrency 5    # cuts the false-positive rate
pnpm deepsec export --format md-dir --out ./findings
```

The workspace is **deliberately not in git**: `data/*/INFO.md` maps this repository's
security-sensitive surface, and exported findings describe vulnerabilities that are not fixed
yet. `npx deepsec init` recreates it.

### Supply chain

| Gate | What it stops |
| --- | --- |
| `minimumReleaseAge: 1440` (pnpm) | A package published in the last 24h cannot be installed at all — the window a malicious publish relies on. First-party Nuxt and Convex packages are exempt |
| `trustPolicy: no-downgrade` (pnpm) | A version whose provenance or signature is weaker than an earlier one — an account-takeover tell |
| `blockExoticSubdeps` (pnpm) | A transitive dependency from a git repository or a raw tarball, bypassing the registry |
| Dependabot `cooldown: 2` days | Kept one day wider than the pnpm gate so it never proposes a version pnpm will refuse. Security updates are exempt, so CVE fixes ship immediately |
| `dependency-review` (PRs) | Known CVEs and malware in the dependency delta |
| `osv` (weekly) | Advisories filed against a dependency that stopped changing |
| `verifyDepsBeforeRun: error` | A lockfile that no longer matches the manifests |
| `installed-check` | A declared peer range wider than what the dependency itself accepts |
| `pack` job | Builds the real tarball; `publint` + `attw` lint its shape; a content check refuses sources outside `src/convex`, tests, and any lifecycle script a consumer's package manager would run; a phantom-dependency walk refuses any import a consumer is not guaranteed to have; the tarball is installed with plain npm and with strict pnpm, its Convex component codegen'd from the installed copy, and `npm audit signatures` verifies every dependency's registry signature |

Dependabot owns every dependency PR — npm versions and GitHub Actions digests alike.

### Installed apps

Seven GitHub Apps are installed on the repository, and this is everything each one can write.
None of them can push to `main`: the `main-pr-gate` ruleset takes pull requests only, and its
bypass list names no app. None can publish to npm: the only credential npm accepts is the OIDC
token of a job running in the `Release` environment, from `main`, in `release.yml`.

| App | Can write | Where to see it |
| --- | --- | --- |
| [pkg.pr.new](https://github.com/apps/pkg-pr-new) | One comment per pull request; preview builds, published to pkg.pr.new and nowhere else | `preview.yml`, and the comment on any pull request |
| [CodeRabbit](https://github.com/apps/coderabbitai) | Reviews and comments on pull requests | `.coderabbit.yaml`, and its reviews |
| Copilot cloud agent | A branch and a pull request, only when a maintainer assigns it an issue or invokes it | its workflow in the Actions tab (`gh workflow list`) |
| Dependabot | Branches and pull requests for dependency updates | `.github/dependabot.yml`, and its workflow in the Actions tab |
| [Socket Security](https://github.com/apps/socket-security) | Check runs and one comment per pull request on dependency changes | `socket.yml`, and its checks on any pull request |
| [Codecov](https://github.com/apps/codecov) | Coverage check runs and a comment per pull request | the coverage upload step in `ci.yml`, and the `codecov/*` checks |
| [Vercel](https://github.com/apps/vercel) | Deployments and deployment statuses for `main` (the website); never a commit | `website/vercel.json`, and the Deployments tab |

### CI and release hardening

- Every third-party action is pinned to a full commit SHA, never a tag, and GitHub enforces it
  (`sha_pinning_required`).
- `persist-credentials: false` on every checkout. The one job that pushes carries the token in a
  single step's environment, so it never sits in `.git/config` while dependencies install.
- [zizmor](https://docs.zizmor.sh) and [actionlint](https://github.com/rhysd/actionlint) analyse
  the workflows themselves — template injection, unpinned actions, impostor commits, credential
  persistence, invalid expressions. Accepted findings carry their reasoning.
- The release is three jobs so the credentials never meet the code: the job that tags holds no npm
  credential and cannot start until a maintainer approves the run; the job that builds holds
  nothing; the job that publishes checks out nothing, installs nothing, runs behind
  `step-security/harden-runner` in `block` mode with an allowlist of GitHub, npm and Sigstore, and
  works in a fixed order — attest the tarball, create the GitHub Release, then stage on npm — so
  nothing reaches npm without its proof. `Release Prepare` is split the same way.
- Every release carries its own proof: the tarball and its SBOM are attested with
  `actions/attest-build-provenance` (`gh attestation verify nuxt-backend-<version>.tgz --owner qruto`),
  the attestation bundle and the CycloneDX SBOM of the package's production dependencies are assets
  of the immutable GitHub Release, and npm's provenance covers the same tarball.
- **No stored credentials at all.** Publishing uses npm **Trusted Publishing** over OIDC bound to
  a `main`-only environment, and coverage uploads use Codecov's OIDC — no long-lived token exists
  anywhere in this repository, and a workflow edited on a branch cannot reach either service.
  `id-token: write` is granted only to jobs that run no pull-request-authored code and install
  nothing. Releases are **staged**: nothing becomes installable until a maintainer approves it with
  2FA, after npm's malware scan.
- The release refuses a commit whose CI run is not a completed success.

[RELEASE.md](./RELEASE.md) has the whole flow, and the repository rules
(`.github/rulesets/`) that a weekly job checks against what GitHub is actually running.

### GitHub-native

fallow deliberately leaves credentials to GitHub, so these settings are what catch them. They are
part of the repository's configuration, not its files; the weekly Scorecard run reports on them.

| Setting | State | Why |
| --- | --- | --- |
| Private vulnerability reporting | on | The reporting path at the top of this file |
| Dependabot security updates | on | Advisories against the resolved lockfile |
| Dependabot malware alerts | on | A malicious publish of an already-pinned transitive |
| Secret scanning | on | Detects a committed credential |
| Push protection | on | Blocks the commit outright instead of reporting it after the fact |
| Code scanning (CodeQL) | on, `extended` | The default suite plus the JS/TS and `actions/*` queries |
| Non-provider patterns | **off**, deliberately | Generic keys with no vendor prefix — a documented false-positive class |

No test fixture carries a value shaped like a provider credential: a test builds one at run time
(`test/helpers/secrets.ts`), and `test/unit/secret-literals.test.ts` fails on a literal
`whsec_…`, `re_…`, `polar_…`, `sk_live_…`/`sk_test_…`, AWS key id or GitHub token in any
file git would commit, except the vendored agent skills (`.agents/`, `.claude/`, upstream's text),
the lockfile and binaries. It is an early warning before a push, with its own patterns, not a
second scanner: secret scanning still reads every file, the vendored skills included.

### Open alerts, and why

The alerts a maintainer dismisses rather than fixes, each with where its code runs. Each was
traced on 2026-10-18 or later (the dependency rows re-checked on 2026-12-23); the
reason to dismiss with is the last sentence of its row. `osv-scanner.toml` skips the same
advisories in the weekly scan, each until 2027-01-31, plus four whose osv.dev records lost an
upper bound (the Nuxt versions here are past their fixes).

| Alert | What it is | Reachability |
| --- | --- | --- |
| CodeQL #139: `js/file-access-to-http` in `src/diagnostics/engine.ts` | An outbound request whose URL comes from a file | `nuxt-backend doctor` POSTs an empty body to the deployment's own HTTP-actions origin, read from the project's `.env.local` (the only place a local or self-hosted deployment's site port is written). No file content but that origin leaves the machine. *Used in tests* does not fit; *false positive* does. |
| CodeQL #138: `js/file-access-to-http` in `src/cli/eject.ts` | The same query | `nuxt-backend upgrade` fetches the packaged copy of an ejected file from jsDelivr (`cdn.jsdelivr.net/npm/nuxt-backend@<version>/<path>`) to diff it. The version comes from the stamp `eject` wrote into that file, URL-encoded, and the path is one of the package's own; nothing else from the file is sent. *False positive.* |
| CodeQL #137: `js/file-access-to-http` in `scripts/try/kit.mjs` | The same query | The contributor kit asks `http://127.0.0.1:<port>` whether the local deployment on that port is this checkout's, with the port read from `website/.env.local`. A loopback request in a repository script, never shipped. *False positive.* |
| Dependabot: `minimatch` 10.2.6 (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4, medium, patched only in 11) | Denial of service through glob-part amplification; `escape()` output that matches more or less than its input | Through typescript-eslint (ESLint, and the i18n plugin's build-time parser), TypeDoc, `editorconfig` (js-beautify's CLI) and `readdir-glob` (archiver, under Nitro): development and build tooling, each matching the repository's own config patterns. The amplification needs an `optimizationLevel` of 2 or more, which none of them sets, and only `editorconfig` calls `escape()`, which the test utils never load. Nothing in what the package ships depends on it (`pnpm why minimatch --prod --filter nuxt-backend` is empty), and 10.x gets no backport. *Vulnerable code is not actually used.* |
| Dependabot: `tar` 7.5.22 (19 alerts, high and medium, patched in 8.0.0 or 8.0.2; one in 7.5.24) | Parsing and extraction flaws when reading an archive (PAX headers, entry bookkeeping, memory) | Through `@mapbox/node-pre-gyp` under `@vercel/nft`, Nitro's build-time file tracer, which loads node-pre-gyp only to evaluate `find()` calls; only its install and package commands load `tar`, and nothing here runs them, so no archive is ever extracted. node-pre-gyp asks for `^7.4.0`, so `tar` 8 cannot resolve, and 7.5.24 fixes one advisory while keeping the rest. *Vulnerable code is not actually used.* |
| Dependabot: `ws` 8.21.3 (GHSA-37g9-w4hg-h9qr, high, patched in 8.23.0) | Memory exhaustion through unbounded automatic pong responses | `engine.io-client` (Nuxt Content's preview mode, through `socket.io-client`) allows `~8.21.0` but runs in the browser, where the native WebSocket replaces `ws`. Every other copy is past the fix. *Vulnerable code is not actually used.* |
| Dependabot and osv-scanner: `css-what` 7.0.0 (3 alerts, medium, patched in 8.1.0) and `domutils` 3.2.2 (6 alerts, high and medium, patched in 4.1.0) | Deeply nested or very many nodes and selectors exhaust the CPU or the call stack | Through `css-select` under `svgo`, whose newest release allows neither fix. It runs at build time only, in cssnano and webpack's minimizer, over the SVG in the repository's own stylesheets. *Vulnerable code is not actually used.* |
| Dependabot and osv-scanner: `parse5` 7.3.0 (GHSA-wp8c-jm64-5g84, high, patched in 8.1.1) | Two lone surrogates in a row throw an uncaught error | Only in the docs site, through `hast-util-raw` under Nuxt Content, which reads the site's committed content at build time. *Vulnerable code is not actually used.* |
| Dependabot and osv-scanner: `cron-parser` 4.9.0 (GHSA-r9w7-75q6-r884, medium, patched in 5.10.1) | A very long schedule text exhausts the memory | Through `@convex-dev/crons`, whose newest release asks for `^4.9.0`: a development dependency here, and an optional peer the package never calls. An app that lets people type a whole schedule is exposed; the docs' example takes a checked hour. *Vulnerable code is not actually used.* |
| Dependabot and osv-scanner: `zod` 3.25.76 (GHSA-mrhx-c7xc-m3w5, high, patched only in 4.6.6) | Validating an oversized constrained collection can exhaust memory | Only in the docs site, through Nuxt Content's own schema code (and `zod-to-json-schema` under it), which validates the site's committed content at build time. The package's runtime resolves zod 4.6.7. *Vulnerable code is not actually used.* |
| Secret scanning #1 and #2: Stripe webhook signing secret in `test/unit/webhook-guard.test.ts` | Two made-up `whsec_` fixtures, never issued by any provider | Gone from the tree: the test builds its secrets at run time now. They stay in history. *Used in tests.* |

## Known limits

What the package does for an app is in the [security guide](https://nuxt-backend.dev/docs/ship/security). Its [Guarantees](https://nuxt-backend.dev/docs/ship/security/guarantees) name the test behind each promise, and [Surface](https://nuxt-backend.dev/docs/ship/security/surface) lists everything an outsider can reach. These limits are known and accepted, so a report about one needs a new way to use it:

| Limit | Why it stands |
| --- | --- |
| Session tokens are stored as they are | Whoever can read the deployment's data could act as any signed-in account. Keep the dashboard and the deploy keys to the people who need them ([Access](https://nuxt-backend.dev/docs/ship/security/access)) |
| A `user` query can lag up to fifteen minutes behind a ban or a sign-out | It reads the short token. Every write, and every `member` and `admin` function, reads the account again |
| The page guard reads the token's claims without checking its signature | It decides what a page shows, on a token its own server fetched. The data behind the page is guarded by the functions |
| An AI stream can be read by anyone who has its id | The id can't be guessed, and only the caller who started the stream receives it |
| A bot-check proof works more than once | It lasts a minute, for one route and one address, whose own limits still apply |
| With no bot check set up, nothing asks whether a caller is human | `doctor --prod` warns about it |
| While sign-up is closed or paused, the answer tells whether an address has an account | People with an account must still get in. Each try counts against the deployment's limit on codes |
| The deployment-wide ceilings on codes, passkey prompts and AI can let a burst through | They count a moment late, so that sign-ins never wait on each other. What passed is taken from the next windows |
| A claimed gift keeps its credits after a refund | The friend may have spent them already |
| A discount put on a running subscription by your own server code skips the provider's limit per customer | The provider doesn't check it there. Keep your own record |
| After an erasure, the billing component keeps the subscription's dates, plan and ids, and the reason given for a cancellation | It can't delete them yet. No name or address stays ([Privacy](https://nuxt-backend.dev/docs/ship/compliance/privacy)) |
| The dev inbox is public to anyone who knows a test address | Off unless `EMAIL_DEV_INBOX` is set, never in production, and never an administrator's mail |
| The health route is public | Uptime checks need it. It names each capability's state. The detail is for administrators |
| The DevTools tab can be reached by whoever reaches the dev server | It runs only under `nuxt dev` |

Up to 0.6, this file also kept the notes of each manual review. They stay readable [in the 0.6.0 version](https://github.com/qruto/nuxt-backend/blob/v0.6.0/SECURITY.md#review-notes).
