import { makeFunctionReference } from 'convex/server'
import type { ApiAnswer, ApiCall } from '../keys/endpoints.js'
import { isMissingFunction, type Refusal, type RefusalWords } from '../keys/refusals.js'
import { type ApiRouteDescription, operationNames } from '../keys/routes.js'
import type { AgentTool } from './mcp.js'
import type { AgentCtx } from './oauth.js'

// The app's own tools: the endpoints of `backend.defineApi` that say
// `tool`. An assistant's call goes the way an API key's does, through the
// functions of the file that holds the list, which read the connection
// again in the transaction that does the work.

/** The words an assistant's model reads of a refusal with no sentence of its own. */
export const AGENT_WORDS: RefusalWords = {
  unauthenticated: 'This connection does not work any more. The person has to connect you again.',
  forbidden: 'You may not do this.',
  reauthentication_required: 'Only the person can do this, in the app.',
  no_workspace: 'This needs a workspace.',
  not_found: 'There is no such thing in this workspace.',
  rate_limited: 'Too many calls.',
  insufficient_credits: 'The workspace does not have enough credits. The person can buy more in the app.',
  feature_required: 'The workspace\'s plan does not include this. The person can change it in the app.',
  quota_exceeded: 'A limit of the workspace\'s plan is reached.',
  invalid_input: 'The arguments are not valid.',
  not_ready: 'This is not ready yet.',
  unavailable: 'A service this needs is not available. Try again later.',
}

/** A refusal as a model reads it: the sentence, how long to wait, then the code and its fields as data. */
export function refusalText({ code, detail, fields: { retryAfter, ...fields } }: Refusal): string {
  const wait = typeof retryAfter === 'number' ? ` Try again in ${Math.max(1, Math.ceil(retryAfter / 1000))} seconds.` : ''
  return `${detail}${wait}\n${JSON.stringify({ code, ...fields })}`
}

/** Methods whose second call does what the first one did (RFC 9110 §9.2.2): an assistant that lost the answer may ask again. */
const REPEATABLE = ['PUT', 'DELETE']

/** One endpoint as a tool. */
function toolOf(route: ApiRouteDescription, name: string, file: string): AgentTool {
  const { method, summary, description, permission, write, input, output, tool } = route
  const { destructive = true, openWorld = false } = tool === true ? {} : tool!
  // Older assistants take an object for an answer and nothing else, so any other value goes in one.
  const wrapped = output.type !== 'object'
  return {
    name,
    title: summary,
    description: [/[.!?]$/.test(summary) ? summary : `${summary}.`, description].filter(Boolean).join(' '),
    inputSchema: { ...input },
    outputSchema: wrapped ? { type: 'object', properties: { result: output }, required: ['result'], additionalProperties: false } : { ...output },
    annotations: write ? { readOnlyHint: false, destructiveHint: destructive, idempotentHint: REPEATABLE.includes(method), openWorldHint: openWorld } : { readOnlyHint: true, openWorldHint: openWorld },
    permission,
    run: async (ctx, { kind, id }, args) => {
      const call: ApiCall = { caller: { kind, id }, asks: { route: route.name, body: JSON.stringify(args) } }
      const { json }: ApiAnswer = write
        ? await ctx.runMutation(makeFunctionReference<'mutation'>(`${file}:write`), call)
        : await ctx.runQuery(makeFunctionReference<'query'>(`${file}:read`), call)
      const value = JSON.parse(json) as unknown
      return wrapped ? { result: value } : value as Record<string, unknown>
    },
  }
}

/** The tools a file of endpoints offers. An app without the file has none of its own. */
export async function appTools(ctx: AgentCtx, file: string): Promise<AgentTool[]> {
  let routes: ApiRouteDescription[]
  try {
    routes = await ctx.runQuery(makeFunctionReference<'query'>(`${file}:describe`), {}) as ApiRouteDescription[]
  }
  catch (error) {
    if (isMissingFunction(error)) return []
    throw error
  }
  const names = operationNames(routes)
  return routes.flatMap((route, index) => route.tool ? [toolOf(route, names[index]!, file)] : [])
}
