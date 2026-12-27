---
name: nuxt-backend-upgrade
description: Upgrading a Nuxt app to a new version of nuxt-backend, or from a preview build of main to 0.2. The steps in order (install, nuxt-backend upgrade to repair the scaffold and migrate the data, refresh the agent files and skills, read the changelog, type check), and the rename map, every composable, component, factory, option, type and constant a release renamed, reshaped or removed, each with what replaces it and the Upgrade page section that explains it. Use when bumping nuxt-backend, when code written for an earlier version fails on a name that no longer exists, or when doctor or the type check reports what an upgrade changed. Read the nuxt-backend core skill first.
---

# nuxt-backend: upgrade

An upgrade changes the package in `node_modules`, the guidance that ships with it, and sometimes
the scaffold. The `nuxt-backend` core skill holds the rules every change follows; this one walks
an upgrade, and [references/upgrade.md](references/upgrade.md) has every renamed name;
[references/api.md](references/api.md) has `nuxt-backend upgrade`'s flags and its `--json` shape.

`nuxt-backend upgrade` repairs the scaffold, rewrites `backend/api.lock.json` and runs the
package's data migrations. It rewrites none of the app's code: a release that renames or removes
a public name says so in the changelog, with the edit to make, and you make it. On an app still
laid out as 0.6 laid it out (a file per domain), it writes `backend.ts`, the managed files and
the lock beside them, deletes nothing, and lists the 0.6 files to delete in `layout.delete`:
move each file's options into `defineBackend` first.

## The steps, in order

1. **Preview**: `npx nuxt-backend@<version> upgrade --dry-run --json`. It writes nothing. `next`
   lists the steps left, in order, with the packages to install: follow it, and use the steps here
   for what each one means. Every command prints the envelope, `{ schema, ok, command, version,
   dryRun, deployment, data, errors, next }`.
2. **Install the new version** with the project's package manager, with the packages `next` adds.
   Stop a running `npx nuxt-backend dev` first, or it pushes an app half moved. Read `version` in
   `node_modules/nuxt-backend/package.json` to confirm it.
3. **Upgrade**: `npx nuxt-backend upgrade --json`. It makes the repairs `doctor --fix` makes
   (`data.scaffold`), rewrites the lock (`data.api`: each public function the version adds, removes
   or changes; show it to the user, since `doctor` fails until the new lock is committed) and runs
   the package's data migrations on the dev deployment (`data.migrations`). `needs-push` there means
   the deployment still runs the old backend: step 7 comes back to it. A `pools` failure before
   that push is harmless.
4. **Refresh what you read**: `npx nuxt-backend init --agents` rewrites the `nuxt-backend` section
   of `AGENTS.md`, adds the developer server to `.mcp.json`, and copies the installed version's
   skills into `.agents/skills/`. Read the refreshed skills, this one included, before the edits.
5. **Make the edits.** Read the [changelog](https://nuxt-backend.dev/docs/operate/releases/changelog)
   for the releases between the old version and the new one, oldest first, and make each edit it
   names. A renamed or removed name is in [references/upgrade.md](references/upgrade.md) too.
6. **Type check the app.** Each error on a package name is a rename: look it up in
   [references/upgrade.md](references/upgrade.md).
7. **Push, migrate, resync**, in this order:
   - On Stripe, Dodo or Creem, coming from 0.6: `npx nuxt-backend billing sync` first.
   - Run `npx nuxt-backend dev` once, which pushes, and stop it.
   - `npx nuxt-backend upgrade --json` again, for the data migrations.
   - An app that bills: `npx nuxt-backend billing resync`, which reads each customer's billing back
     from the provider.
   - On Polar, coming from 0.6: `npx nuxt-backend billing sync` last, once the resync is done. It
     takes 0.6's credit benefits off the products, which can empty balances the resync has yet to
     carry over.
8. **Check**: `npx nuxt-backend doctor`, and follow each finding's fix line until none fails.
9. **Tell the user** what changed in their code, and what is left for them: a provider setting, a
   production env push, and production itself. `npx nuxt-backend upgrade --prod --dry-run --json`
   lists production's steps in `next`, in the order of step 7. `npx nuxt-backend deploy` and
   `deploy --build` run the data migrations after their push; any other deploy needs
   `npx nuxt-backend upgrade --prod --yes` after it. That run erases for good the accounts people
   asked to delete whose date has passed: tell the user how many (`data.erasures.due` of the dry
   run). All of these write production: run them only when the user says so.

`ok` is false, with the cause in `errors`, when a migration or a backfill failed, or an account
deletion was not scheduled again.

## Applying the Upgrade page

The [Upgrade page](https://nuxt-backend.dev/docs/operate/releases/upgrade) has a section per change
that needs an edit, newest release first. Take the releases newer than the app's version oldest
first, and the sections of 0.7.0 in the page's order, top to bottom. Some need an edit nothing
finds in code, such as a provider setting or a label.

## From a preview build

`0.1.0` on npm was a test publish, so most apps start on 0.2 directly. An app built on a preview
of `main` (`https://pkg.pr.new/qruto/nuxt-backend@main`) before 0.2.0 meets the changes between
the previews, which the rename map no longer carries. They are on the
[Upgrade page as 0.2.1 published it](https://github.com/qruto/nuxt-backend/blob/v0.2.1/website/content/docs/05.ship/6.releases/4.upgrade.md),
newest first: make the edits of every section newer than the build, oldest first, the same way.

## Reading the rename map

[references/upgrade.md](references/upgrade.md) lists each entry under the Upgrade page section
that explains it, in the page's order, newest first. A one-for-one rename always leads to a name
the installed version has, so a name renamed twice leads straight to the current one:

- **renamed**: the same thing under a new name; write the **Now** column.
- **reshaped**: the same name, called or read differently; the note and the section say how.
- **removed**: gone; **Now** names what to use instead, and a — means nothing replaces it.

The table "Renamed one for one" at its top, when a release renamed a name one for one, is the quick
lookup. The core skill's `references/renames.json` holds the same entries as data, one a line: an
entry names its section and the files to search by key, and the `sections` and `scopes` at the top
of the file give the section's link and the globs. Search `server/`, `shared/`,
`vitest.config.ts` and the app's own docs for the names too. The core skill's `references/surface.json` has every name the
installed version has: check a name there before writing it.

## Tasks

<!-- generated:tasks -->
- [Upgrade to a new version](https://nuxt-backend.dev/docs/operate/releases/upgrade): Move your app to a new release: install it, let nuxt-backend upgrade repair the scaffold and run the package's data migrations, and make the edits its sections list. The moves to 0.8 and to 0.7.0 are numbered procedures.
<!-- /generated:tasks -->
