/** One packaged function, as the manifest lists it. */
export interface FunctionRow {
  name: string
  domain: string
  kind: 'query' | 'mutation' | 'action'
  visibility: 'public' | 'internal'
  /** The hash of its argument validator. */
  args: string
  /** The hash of its return validator, or `null` without one. */
  returns: string | null
  /** Its policy, keys sorted; `null` for a function not on the package's builder yet. */
  policy: { access: string, [key: string]: unknown } | null
  /** The limit it spends, `'write'` or `null`, as the builder marks it; read by the tests, left out of the manifest. */
  spends?: 'write' | null
  /** Its argument validator, as `exportArgs()` gives it; left out of the manifest. */
  takes?: string
  /** Its return validator, as `exportReturns()` gives it (`'null'` without one); left out of the manifest. */
  answers?: string
  /** The key of `defineBackend` it exists under, when it is not in every app: `billing`, `admin.reports`. */
  needs?: string
  /** The module that exports it as it stands, when its domain has left the forwarders. */
  module?: string
}

/** The generated module, from the repository root. */
export declare const API_FILE: string
/** The generated manifest, from the repository root. */
export declare const MANIFEST_FILE: string
/** The modules whose exports are packaged functions as they stand. */
export declare const STATIC_MODULES: ReadonlyArray<{ domain: string, module: string }>

/** The keys of `defineBackend` that turn functions on, each with options that set it. */
export declare const GATES: ReadonlyArray<{ needs: string, options: Record<string, unknown> }>

/** The hash of a validator, from the JSON `exportArgs()` or `exportReturns()` gives. */
export declare function validatorHash(json: string): string

/** One function's manifest row. Throws for a value it cannot classify. */
export declare function functionRow(name: string, domain: string, fn: unknown, where?: { module?: string, needs?: string }): FunctionRow

/** Every packaged function, by name: the forwarded ones, then the static modules' exports. */
export declare function functionRows(
  forwarded: ReadonlyMap<string, { domain: string, fn: object }>,
  modules?: ReadonlyArray<{ domain: string, module: string, exports: Record<string, unknown> }>,
  needs?: ReadonlyMap<string, string>,
): FunctionRow[]

/**
 * The key each function needs, from what each set of options builds, and the
 * functions of the instance with every gate on. Throws for a function no one
 * gate accounts for.
 */
export declare function neededKeys<F>(built: (options: Record<string, unknown>) => ReadonlyMap<string, F>): { needs: Map<string, string>, whole: ReadonlyMap<string, F> }

/** The text of `src/convex/api.ts`. */
export declare function apiText(rows: readonly FunctionRow[]): string

/** The text of `src/convex/api.manifest.json`. */
export declare function manifestText(rows: readonly FunctionRow[]): string

/** The rows of the package as it stands: builds the instance from the sources. */
export declare function readFunctionRows(): Promise<FunctionRow[]>
