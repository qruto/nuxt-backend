import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/** A flag's stored override (see `src/convex/flags/rules.ts`), as the component keeps and returns it. */
export const vFlagOverride = v.object({
  enabled: v.optional(v.boolean()),
  users: v.optional(v.array(v.string())),
  workspaces: v.optional(v.array(v.string())),
  plans: v.optional(v.array(v.string())),
  rollout: v.optional(v.number()),
  message: v.optional(v.string()),
})

/**
 * An override as the table holds it. `winner` is 0.6's experiment winner,
 * which nothing reads since 0.7: declared only until the 0.7.0 package
 * migration `flagWinners` has removed it from every row, so a push onto a
 * deployment that holds one passes. Kept while an app can come from 0.6.
 */
const vStoredFlagOverride = v.object({
  ...vFlagOverride.fields,
  /** @deprecated Read by nothing since 0.7; removed by a 0.7.0 package migration. Kept while an app can come from 0.6. */
  winner: v.optional(v.string()),
})

/**
 * Feature flags (see `flags.ts`): one row per flag an administrator
 * overrode, the app's own and the package's kill switches alike. A flag
 * without a row holds its default from code. Who changed it, and when, is
 * on the audit trail (`flag.changed`), so a row names no account but the
 * ones it targets, which an account's erasure removes.
 */
export const flagTables = {
  flagOverrides: defineTable({
    key: v.string(),
    override: vStoredFlagOverride,
    updatedAt: v.number(),
    /**
     * What set the override when it was not an administrator: `spend_limit`
     * for the `pause_ai` the AI spend limit turned on, which only its own
     * reset clears. An administrator's write clears it.
     */
    setBy: v.optional(v.literal('spend_limit')),
    /**
     * When the AI spend limit last turned this `pause_ai` on. An
     * administrator who turns it off again that UTC day keeps AI on for the
     * rest of it; from the next day on, the limit works again.
     */
    limitReachedAt: v.optional(v.number()),
  })
    .index('key', ['key']),
}
