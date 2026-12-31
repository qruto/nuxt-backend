# Directory listings

The texts that go to the public directories after a release (see
[RELEASE.md → After a release](../../RELEASE.md#after-a-release)). Kept here so they are reviewed with the
code they describe, not written in a browser on release day. A listing is public and carries the
maintainer's name, so the maintainer sends it, after reading the text once more.

| Directory | What we have | How it goes in |
|---|---|---|
| [nuxt.com/modules](https://nuxt.com/modules) | `ISSUE.md`, `backend.yml`, `nuxt-backend.svg` | The "Module Listing Request" issue form of [nuxt/modules](https://github.com/nuxt/modules) |
| [Convex components](https://www.convex.dev/components) | `CONVEX.md` | [The submit form](https://www.convex.dev/components/submit), behind a sign-in |
| [Vercel templates](https://vercel.com/templates) | `VERCEL.md` | [The submit form](https://vercel.com/templates/submit), once the project hosts a demo and Vercel takes entries again; the file says why neither is so today |

## nuxt.com/modules

- `ISSUE.md` is the listing request, field by field. New modules go through the issue form; pull requests
  there are for updates.
- `backend.yml` is the entry itself, for `modules/backend.yml` in that repository. The issue offers it in
  case a pull request suits the maintainers better. The registry re-reads `description`, `compatibility`
  and the docs URL from the published package every week, so they must agree with it: the docs contract
  test holds the description to `package.json` and the Nuxt range to `src/module.ts`. `type` is
  `3rd-party`, which the sync sets for every repository outside the nuxt and nuxt-modules organizations.
- `nuxt-backend.svg` goes under that repository's `icons/`: the house mark on a dark ground (written by
  `pnpm icons:generate`), which reads on a light page and a dark one alike.
