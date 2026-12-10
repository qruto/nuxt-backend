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
  /** The module that exports it as it stands, when its domain has left the forwarders. */
  module?: string
}

/** The generated module, from the repository root. */
export declare const API_FILE: string
/** The generated manifest, from the repository root. */
export declare const MANIFEST_FILE: string
/** The modules whose exports are packaged functions as they stand. */
export declare const STATIC_MODULES: ReadonlyArray<{ domain: string, module: string }>

/** The hash of a validator, from the JSON `exportArgs()` or `exportReturns()` gives. */
export declare function validatorHash(json: string): string

/** One function's manifest row. */
export declare function functionRow(name: string, domain: string, fn: object, module?: string): FunctionRow

/** Every packaged function, by name: the forwarded ones, then the static modules' exports. */
export declare function functionRows(
  forwarded: ReadonlyMap<string, { domain: string, fn: object }>,
  modules?: ReadonlyArray<{ domain: string, module: string, exports: Record<string, unknown> }>,
): FunctionRow[]

/** The text of `src/convex/api.ts`. */
export declare function apiText(rows: readonly FunctionRow[]): string

/** The text of `src/convex/api.manifest.json`. */
export declare function manifestText(rows: readonly FunctionRow[]): string

/** The rows of the package as it stands: builds the instance from the sources. */
export declare function readFunctionRows(): Promise<FunctionRow[]>
