/**
 * The release line these docs describe. Docus's openapi.json and llms.txt
 * read it, and the docs chrome shows it with an amber "unreleased" light
 * until `released` flips. It flips in the release pull request, the one that
 * moves package.json to this line, so the merged docs and the tag agree.
 *
 * An unreleased line lives on its `release/<line>` branch, which deploys as a
 * preview; main holds the released line and serves nuxt-backend.dev
 * (website/README.md).
 */
export const DOCS_VERSION = { line: '0.7.x', released: false } as const
