/** A request to this machine and nowhere else: an answer that points to another address fails. */
export async function local(url, init) {
  const { hostname } = new URL(url)
  if (hostname !== 'localhost' && hostname !== '127.0.0.1') throw new Error(`${hostname} is not this machine`)
  // fallow-ignore-next-line security-sinks -- a loopback address alone gets past the line above; verified 2026-12-31
  return await fetch(url, { ...init, redirect: 'error' })
}
