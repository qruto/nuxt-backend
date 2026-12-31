import { httpActionGeneric, type GenericActionCtx, type GenericDataModel } from 'convex/server'
import { convexToJson, type JSONValue, jsonToConvex, v, type PropertyValidators, type Value } from 'convex/values'
import type { Reservation } from '../billing/types/records.js'
import type { Ai, MeteredStreamOptions, MeteredUsage } from './config.js'
import type { AiContext } from './context.js'
import type { AiMetering } from './metering.js'
import { failedRun, type ModelCall, modelIdOf } from './models.js'
import { creditsInUsd, finalizeCost } from './pricing.js'
import { imageStore, type ProvenanceRefs } from './provenance/index.js'
import { streamText } from './stream-text.js'
import { getBackendError } from '../core/errors.js'
import { logBackend } from '../core/log.js'
import { vStreamBody } from './validators.js'

/**
 * Metered, persisted token streams: `start` reserves the credits and creates
 * the stream, with the timer that ends one nobody opens; the HTTP dispatcher
 * runs the registered handler, then settles a delivered stream or releases an
 * interrupted one.
 */
export function createStreams(
  { config, requests, refuseAi, corsOrigin, streamTimeout, streamRegistry, recordCost, fn }: AiContext,
  { prepareCall, closeSpend, releaseMetered, checkDefinition, modelPicker }: AiMetering,
): Pick<Ai, 'stream' | 'httpHandler'> {
  const stream: Ai['stream'] = (definition) => {
    checkDefinition(definition, 'ai.stream')
    if (streamRegistry.has(definition.name)) {
      throw new Error(`[nuxt-backend] Duplicate ai.stream name '${definition.name}'.`)
    }
    streamRegistry.set(definition.name, definition as unknown as MeteredStreamOptions<PropertyValidators, unknown>)

    // Starting one spends the caller's credits, so it is theirs alone: a visit is refused.
    const start = fn.action('stream.start', {
      policy: { access: 'user', sensitive: true },
      // It spends its own named limit (`ai` by default) before anything is counted, not `write`.
      limit: false,
      args: definition.args,
      returns: v.object({ streamId: v.string() }),
      handler: (async (ctx: GenericActionCtx<GenericDataModel>, args: Record<string, unknown>) => {
        const { cost, usage, reservation } = await prepareCall(ctx, definition, args)
        try {
          const streamId = await ctx.runMutation(requests.createRequest, {
            name: definition.name,
            entityId: reservation.entityId,
            userId: usage.userId,
            // Convex's own JSON: an int64 or bytes have no form in plain JSON.
            args: JSON.stringify(convexToJson(args as Value)),
            meterId: reservation.meterId,
            cost,
            externalId: reservation.externalId,
            // A stream that is started and never opened (the browser closed
            // before the HTTP call) gives its credits back, and can't be
            // opened from then on.
            expireAfter: streamTimeout === false ? undefined : streamTimeout,
            keepFor: config.streamRetention,
          })
          return { streamId }
        }
        catch (error) {
          // Nobody was handed a stream to open, and none has a timer: the credits go back here.
          if (definition.meter !== false) await releaseMetered(ctx as never, reservation)
          throw error
        }
      }) as never,
    })

    // The unguessable stream id is the capability: `start` handed it to its caller.
    const body = fn.query('stream.body', {
      policy: { access: 'public' },
      args: { streamId: v.string() },
      returns: vStreamBody,
      handler: async (ctx, { streamId }) => await ctx.runQuery(requests.readStream, { streamId }),
    })

    return { start, body }
  }

  const httpHandler = httpActionGeneric(async (ctx, request) => {
    const headers = {
      'Access-Control-Allow-Origin': corsOrigin,
      'Vary': 'Origin',
    }
    let streamId: unknown
    try {
      streamId = ((await request.json()) as { streamId?: unknown }).streamId
    }
    catch {
      return new Response('Bad request', { status: 400, headers })
    }
    if (typeof streamId !== 'string') {
      return new Response('Bad request', { status: 400, headers })
    }
    // Possession of the unguessable stream id is the capability: it was
    // handed to this caller by the authenticated `start` action moments ago.
    const row = await ctx.runQuery(requests.getByStream, { streamId })
    const expired = () => new Response('Stream expired: its credits went back before it was opened', { status: 410, headers })
    if (row?.status === 'released') return expired()
    if (!row || row.status !== 'reserved') {
      return new Response('Unknown or finished stream', { status: 404, headers })
    }
    // The name its definition gave it: the app's own code, and nobody's data.
    const streamLabel = row.name
    const definition = streamRegistry.get(streamLabel)
    if (!definition) {
      logBackend('error', 'ai.stream_unknown', `No ai.stream named '${streamLabel}' is loaded where /ai/stream runs. Import the file that defines it in the backend's http.ts: \`npx nuxt-backend doctor\` prints the line. The http.ts the package manages does it by itself, once \`npx nuxt-backend dev\` or \`deploy\` has run.`)
      return new Response('Unknown stream handler', { status: 404, headers })
    }
    // One dispatch runs the model per reservation: the claim is one
    // transaction, so a second POST of the same stream id (a retry, a
    // replay) loses it here, before any model call. So does one opened
    // after its credits went back: nothing would pay for it.
    const claim = await ctx.runMutation(requests.claimRequest, { streamId })
    if (claim === 'expired') return expired()
    if (claim !== 'claimed') {
      return new Response('Stream already started', { status: 409, headers })
    }

    const reservation: Reservation = {
      entityId: row.entityId,
      externalId: row.externalId,
      reserved: row.meterId !== undefined,
      meter: definition.meter === false ? undefined : definition.meter,
      meterId: row.meterId,
      value: row.cost,
    }
    const usage: MeteredUsage = {
      entityId: row.entityId,
      userId: row.userId,
      meter: definition.meter === false ? undefined : definition.meter,
      cost: row.cost,
    }

    // End the stream, so a page that follows it stops waiting.
    const finish = (credits: 'settled' | 'released', text: 'done' | 'error') => ctx.runMutation(requests.finishRequest, { streamId, credits, text })
    const fail = async () => {
      // An unmetered stream keeps its cost on the row, but the budget never counted it.
      if (definition.meter !== false) await releaseMetered(ctx as never, reservation)
      await finish('released', 'error')
    }
    // AI may have been paused since `start`.
    try {
      await refuseAi(ctx)
    }
    catch (error) {
      await fail()
      const refusal = getBackendError(error)
      if (!refusal) throw error
      return new Response(refusal.code, { status: 503, headers })
    }
    const settle = async (result: unknown, calls: readonly ModelCall[]): Promise<'settled' | 'released'> => {
      if (definition.meter === false) return 'settled'
      try {
        await closeSpend(ctx as never, usage, reservation, {
          finalAmount: finalizeCost(definition.cost, result, usage, calls),
        })
        return 'settled'
      }
      catch (error) {
        // `closeSpend` only throws when the spend was not recorded, and it
        // releases the reservation itself before rethrowing: the stream
        // cost nothing.
        logBackend('error', 'ai.stream_spend_lost', 'A stream was delivered but its spend could not be recorded; its reservation was released, so nobody was charged.', error)
        return 'released'
      }
    }

    // The response goes out at once and the run writes behind it, so the
    // run settles itself, once the handler is done and its text is saved.
    // Settle only a delivered stream; anything else releases (ingested
    // provider events cannot be un-ingested, so the charge happens strictly
    // after success). Should the action die mid-stream, neither runs: the
    // hold the claim renewed lapses by itself, and the request's timer ends
    // the stream.
    const text = streamText(ctx, requests, streamId)
    const run = async () => {
      // The model calls the handler makes, which a reported cost settles from.
      const calls: ModelCall[] = []
      let result: unknown
      let estimatedUsd: number | undefined
      try {
        const storeImage = imageStore(ctx, config.provenance, requests as unknown as ProvenanceRefs, { owner: usage.entityId, userId: usage.userId, calls, model: modelIdOf(definition.model ?? config.model) })
        result = await definition.handler(
          Object.assign(ctx, { usage, model: modelPicker(definition.model, calls), storeImage }) as never,
          jsonToConvex(JSON.parse(row.args) as JSONValue) as never,
          { append: text.append },
        )
        // A handler that returned after every model call failed (a
        // swallowed stream error) failed all the same.
        const failure = failedRun(calls)
        if (failure) throw failure
        await text.save()
        estimatedUsd = creditsInUsd(definition.cost, row.cost)
      }
      catch (error) {
        logBackend('error', 'ai.stream_failed', `A run of the '${streamLabel}' stream failed; it reads failed and its reservation was released.`, error)
        return await fail()
      }
      finally {
        // What its calls cost, done or failed: they were paid for either way.
        await recordCost(ctx, { userId: row.userId, owner: row.entityId }, calls, estimatedUsd)
      }
      await finish(await settle(result, calls), 'done')
    }
    void run().finally(text.close)
    return new Response(text.readable, { headers })
  })

  return { stream, httpHandler }
}
