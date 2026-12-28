import { slugify } from '../../../convex/core/slug.js'

/**
 * The slug of a workspace someone creates: its name's ({@link slugify}),
 * else `workspace` for a name with no letter or digit it keeps (`Мастерская`),
 * and eight hex characters after it. Slugs are unique across the
 * deployment, so two accounts' "Acme" must not collide.
 *
 * @internal
 */
export function workspaceSlug(name: string): string {
  const suffix = Array.from(crypto.getRandomValues(new Uint8Array(4)), byte => byte.toString(16).padStart(2, '0')).join('')
  return `${slugify(name) || 'workspace'}-${suffix}`
}
