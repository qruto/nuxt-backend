// A call into a component the app mounts itself (presence, agent, rag). The
// package cannot tell from `components` whether the mount is there: the
// handle answers any name, and the call is what fails. So the call's failure
// is read, and answered with what to install and mount.

/**
 * How Convex says a called component is not mounted: from a query or a
 * mutation, from an action, and from `convex-test`.
 */
const UNMOUNTED = /^Child component '.+' does not export |^Couldn't resolve \S+$|^Component ".+" is not registered on this /

/**
 * A call into a component of the app's own, refused with `refusal` when that
 * component is not mounted. Any other failure passes as it is.
 *
 * @param call - The call, started: `ctx.runQuery(component.public.list, args)`.
 * @param refusal - The error that says what to install and mount, given what Convex answered.
 */
export async function fromMounted<T>(call: Promise<T>, refusal: (why: string) => Error): Promise<T> {
  try {
    return await call
  }
  catch (error) {
    if (error instanceof Error && UNMOUNTED.test(error.message)) throw refusal(error.message)
    throw error
  }
}
