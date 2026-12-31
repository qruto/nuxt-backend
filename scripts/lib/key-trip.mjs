// An API key, on a real Convex backend and through the app's own address: what
// the tests ask of a stand-in in one process. That the app hands `/api/v1` on
// to the deployment, that a key reads its workspace and has a strip drawn for
// its credits, that a request sent again changes nothing, and that a key which
// was turned off opens nothing.
import { asPerson } from './as-person.mjs'

/** `token` is a workspace owner's, just signed in, with the credits for one strip. The functions are check-panels.mjs's own. */
export async function keyTrip({ origin, token, strip, expect, until, call, local }) {
  const { ask, credits } = asPerson(call, token)

  const { id: keyId, secret } = await ask('backend:createApiKey', { name: 'Website', permissions: ['strips:read', 'strips:draw'], days: 1 }, 'action')
  /** A program's request, and what it reads of the answer. */
  const program = async (path, { method = 'GET', bearer = secret, headers } = {}) => {
    const answer = await local(`${origin}/api/v1${path}`, { method, headers: { authorization: `Bearer ${bearer}`, ...headers } })
    const text = await answer.text()
    return { status: answer.status, replayed: answer.headers.has('idempotent-replayed'), body: text ? JSON.parse(text) : null }
  }

  const listed = await program('/strips')
  expect('an API key reads the workspace\'s strips at /api/v1', listed.status === 200 && listed.body.some(({ idea }) => idea === strip), listed)
  const wrong = await program('/strips', { bearer: `${secret.slice(0, -1)}${secret.endsWith('a') ? 'b' : 'a'}` })
  expect('a wrong key reads nothing', wrong.status === 401 && wrong.body.code === 'unauthenticated', wrong)

  const before = await credits()
  const id = await ask('strips:create', { idea: 'A postbox learns to read' }, 'mutation')
  const draw = () => program(`/strips/${id}/drawing`, { method: 'POST', headers: { 'idempotency-key': 'key-trip-1' } })
  const [first, again] = [await draw(), await draw()]
  expect('a drawing asked for twice with one Idempotency-Key is asked for once', first.status === 204 && !first.replayed && again.status === 204 && again.replayed, [first, again])
  const drawn = await until('the strip to be drawn', async () => {
    const { body } = await program(`/strips/${id}`)
    return body.status === 'ready' && body
  })
  const after = await credits()
  expect('it is drawn, and charged once', drawn.panels.length > 0 && before - after === 30, [drawn, before, after])

  await ask('backend:revokeApiKey', { id: keyId }, 'mutation')
  const off = await program('/strips')
  expect('a key that was turned off reads nothing', off.status === 401, off)
}
