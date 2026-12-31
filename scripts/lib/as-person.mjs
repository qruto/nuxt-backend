/** The app's functions as the person `token` names, by check-panels.mjs's `call`: `ask` answers what one returns and fails on a refusal, and `credits` is what their workspace has left. */
export function asPerson(call, token) {
  const ask = async (path, args, kind) => {
    const answer = await call(path, token, args, kind)
    if (answer.status !== 'success') throw new Error(`${path} answered ${JSON.stringify(answer)}`)
    return answer.value
  }
  return { ask, credits: async () => (await ask('backend:getCredits')).meters[0].balance }
}
