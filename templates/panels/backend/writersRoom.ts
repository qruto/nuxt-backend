// What the writers' room (helper.ts, library.ts, script.ts) puts in front of
// the functions `ai.chat`, `ai.knowledge` and `ai.stream` make. Those take no
// rule of an app's own, so each one that needs a rule is exported wrapped: a
// function of the same name that checks first, then runs the package's in the
// same call. The package's own is never exported beside it, or a client could
// call it and pass the rule by.

/**
 * Run a function the package made inside the one that wraps it: with its
 * context, so a mutation's writes and the wrapper's are one transaction, and
 * under its name, by which the package schedules `reply` and `embed` beside
 * it. The package's function still makes every check of its own; its `args`
 * and `returns` are not read again, so the wrapper declares both.
 *
 * Convex keeps the handler of a registered function under `_handler`, and
 * says nothing of it in its types.
 */
export async function runPackaged<Returns>(registered: object, ctx: object, args: object): Promise<Returns> {
  return await (registered as { _handler: (ctx: object, args: object) => Promise<Returns> })._handler(ctx, args)
}
