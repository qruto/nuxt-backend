import { v } from 'convex/values'
import type {
  DocumentByName,
  GenericDatabaseReader,
  GenericDataModel,
  GenericQueryCtx,
  NamedSearchIndex,
  NamedTableInfo,
  QueryBuilder,
  RegisteredQuery,
  SearchFilterBuilder,
  SearchIndexNames,
  TableNamesInDataModel,
} from 'convex/server'
import { backendError } from '../core/errors.js'

type TableInfo<DM extends GenericDataModel, T extends TableNamesInDataModel<DM>> = NamedTableInfo<DM, T>
type Doc<DM extends GenericDataModel, T extends TableNamesInDataModel<DM>> = DocumentByName<DM, T>
type IndexName<DM extends GenericDataModel, T extends TableNamesInDataModel<DM>> = SearchIndexNames<TableInfo<DM, T>>
type FilterBuilder<
  DM extends GenericDataModel,
  T extends TableNamesInDataModel<DM>,
  I extends IndexName<DM, T>,
> = SearchFilterBuilder<Doc<DM, T>, NamedSearchIndex<TableInfo<DM, T>, I>>
type Finalizer<
  DM extends GenericDataModel,
  T extends TableNamesInDataModel<DM>,
  I extends IndexName<DM, T>,
> = ReturnType<FilterBuilder<DM, T, I>['search']>
type SearchField<
  DM extends GenericDataModel,
  T extends TableNamesInDataModel<DM>,
  I extends IndexName<DM, T>,
> = Parameters<FilterBuilder<DM, T, I>['search']>[0]

/**
 * A search bound to an index and term, ready to refine (`.eq`) and execute
 * (`.take` / `.collect` / `.first`). A blank term short-circuits to an empty
 * result without touching the database.
 */
class SearchExecutable<
  DM extends GenericDataModel,
  T extends TableNamesInDataModel<DM>,
  I extends IndexName<DM, T>,
> {
  private readonly refinements: Array<(q: Finalizer<DM, T, I>) => Finalizer<DM, T, I>> = []
  private readonly db: GenericDatabaseReader<DM>
  private readonly table: T
  private readonly index: I
  private readonly field: SearchField<DM, T, I>
  private readonly term: string

  constructor(db: GenericDatabaseReader<DM>, table: T, index: I, field: SearchField<DM, T, I>, term: string) {
    this.db = db
    this.table = table
    this.index = index
    this.field = field
    this.term = term
  }

  /** Restrict results by an `eq` on a filter field declared on the search index. */
  eq(...args: Parameters<Finalizer<DM, T, I>['eq']>): this {
    this.refinements.push(q => q.eq(...args))
    return this
  }

  private run() {
    return this.db.query(this.table).withSearchIndex(this.index, (q) => {
      let filter = q.search(this.field, this.term)
      for (const refine of this.refinements) filter = refine(filter)
      return filter
    })
  }

  /** Return up to `limit` ranked matches (empty array for a blank term). */
  take(limit: number): Promise<Array<Doc<DM, T>>> {
    if (!this.term) return Promise.resolve([])
    return this.run().take(limit)
  }

  /** Return all ranked matches (empty array for a blank term). */
  collect(): Promise<Array<Doc<DM, T>>> {
    if (!this.term) return Promise.resolve([])
    return this.run().collect()
  }

  /** Return the top-ranked match, or `null` (also `null` for a blank term). */
  first(): Promise<Doc<DM, T> | null> {
    if (!this.term) return Promise.resolve(null)
    return this.run().first()
  }
}

class SearchIndexBound<
  DM extends GenericDataModel,
  T extends TableNamesInDataModel<DM>,
  I extends IndexName<DM, T>,
> {
  private readonly db: GenericDatabaseReader<DM>
  private readonly table: T
  private readonly index: I

  constructor(db: GenericDatabaseReader<DM>, table: T, index: I) {
    this.db = db
    this.table = table
    this.index = index
  }

  /** Set the search field and the user's term to match against it. */
  search(field: SearchField<DM, T, I>, term: string): SearchExecutable<DM, T, I> {
    return new SearchExecutable(this.db, this.table, this.index, field, term)
  }
}

/**
 * A fluent, type-safe builder over Convex's native full-text search. Index
 * names, search fields, and `eq` filter fields are all checked against your
 * schema's `searchIndex` definitions.
 *
 * @example
 * ```ts
 * const results = await search(ctx, 'messages')
 *   .withSearchIndex('search_text')
 *   .search('text', term)
 *   .eq('userId', userId)
 *   .take(20)
 * ```
 */
export function search<DM extends GenericDataModel, T extends TableNamesInDataModel<DM>>(
  ctx: { db: GenericDatabaseReader<DM> },
  table: T,
) {
  return {
    /** Pick the `searchIndex` (by name) to query. */
    withSearchIndex<I extends IndexName<DM, T>>(index: I): SearchIndexBound<DM, T, I> {
      return new SearchIndexBound<DM, T, I>(ctx.db, table, index)
    },
  }
}

/** The options of `backend.search.define`. */
export interface SearchOptions<
  DM extends GenericDataModel,
  T extends TableNamesInDataModel<DM>,
  I extends IndexName<DM, T>,
> {
  /** The table to search. */
  table: T
  /** The `searchIndex` name on that table. */
  index: I
  /** The search field declared on the index. */
  field: SearchField<DM, T, I>
  /** How many results a call gets that names no `limit`. Default 20. */
  limit?: number
  /**
   * Who may call it: `'user'`, the default, anyone signed in; `'public'`,
   * anyone at all. Either way the answer comes from the whole table, so
   * neither is enough for rows that belong to a person or a workspace.
   */
  access?: 'public' | 'user'
}

/** The most results one call of a defined search may ask for. */
const MAX_SEARCH_RESULTS = 100

/** The search queries of an app's own tables, `backend.search`. */
export interface BackendSearch<DM extends GenericDataModel> {
  /**
   * A ready search query over one of your tables: `{ query, limit? }` in,
   * the matching documents out, best match first. Export it from a file in
   * `backend/` and drive it with `useSearch`.
   *
   * It returns any row of the whole table, every field of it, to whoever
   * may call it: `access` decides who that is, not which rows they see.
   * Data that belongs to a person or a workspace needs a query of its own,
   * built with `user.query` or `member.query` and {@link search}, filtered
   * by its owner.
   *
   * @throws TypeError when `limit` or `access` is malformed, as the module loads.
   *
   * @example
   * ```ts [backend/articles.ts]
   * import { backend } from './backend'
   *
   * export const searchArticles = backend.search.define({
   *   table: 'articles',
   *   index: 'search_body',
   *   field: 'body',
   *   access: 'public',
   * })
   * ```
   */
  define: <T extends TableNamesInDataModel<DM>, I extends IndexName<DM, T>>(options: SearchOptions<DM, T, I>) => RegisteredQuery<'public', { query: string, limit?: number }, Promise<Array<Doc<DM, T>>>>
}

/** `backend.search`, over the app's query builder and the check of a signed-in caller. */
export function createSearch<DM extends GenericDataModel>(query: QueryBuilder<DM, 'public'>, requireUser: (ctx: GenericQueryCtx<DM>) => Promise<unknown>): BackendSearch<DM> {
  return {
    define: (options) => {
      const { table, index, field, limit = 20, access = 'user' } = options
      const rule = `backend.search.define (${String(table)})`
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SEARCH_RESULTS) throw new TypeError(`[nuxt-backend] ${rule}: "limit" is a whole number from 1 to ${MAX_SEARCH_RESULTS}.`)
      if (access !== 'public' && access !== 'user') throw new TypeError(`[nuxt-backend] ${rule}: "access" is 'user' or 'public'. Rows that belong to a person or a workspace need a query of your own.`)
      return query({
        args: { query: v.string(), limit: v.optional(v.number()) },
        handler: async (ctx, args) => {
          if (access === 'user') await requireUser(ctx)
          const asked = args.limit ?? limit
          if (!Number.isInteger(asked) || asked < 1 || asked > MAX_SEARCH_RESULTS) throw backendError('invalid_input', { field: 'limit' }, `[nuxt-backend] ${rule}: "limit" is a whole number from 1 to ${MAX_SEARCH_RESULTS}.`)
          return await search(ctx, table).withSearchIndex(index).search(field, args.query.trim()).take(asked)
        },
      })
    },
  }
}
