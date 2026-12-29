import { createFunctionHandle, httpActionGeneric, type GenericActionCtx, type GenericDataModel } from 'convex/server'
import { convexToJson, type JSONValue, jsonToConvex, v, type PropertyValidators, type Value } from 'convex/values'
import type { StreamId } from '@convex-dev/persistent-text-streaming'
import type { Reservation } from '../billing/types/records.js'
import type { Ai, MeteredStreamOptions, MeteredUsage } from './config.js'
import type { AiContext } from './context.js'
import type { AiMetering } from './metering.js'
import { failedRun, type ModelCall, modelIdOf } from './models.js'
import { creditsInUsd, finalizeCost } from './pricing.js'
import { imageStore, type ProvenanceRefs } from './provenance/index.js'
import { getBackendError } from '../core/errors.js'
import { logBackend } from '../core/log.js'
import { vStreamBody } from './validators.js'

/**
 * Metered, persisted token streams: `start` reserves the credits, creates the
 * stream and arms the abandon timer; the HTTP dispatcher runs the registered
 * handler, then settles a delivered stream or releases an interrupted one.
 */
export function createStreams(
  { config, pts, requests, refuseAi, corsOrigin, streamRegistry, recordCost, fn }: AiContext,
  { prepareCall, closeSpend, releaseMetered, armRelease, checkDefinition, modelPicker }: AiMetering,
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
        let streamId: string
        try {
          streamId = await pts.createStream(ctx as never)
          await ctx.runMutation(requests.createRequest, {
            streamId,
            name: definition.name,
            entityId: reservation.entityId,
            userId: usage.userId,
            // Convex's own JSON: an int64 or bytes have no form in plain JSON.
            args: JSON.stringify(convexToJson(args as Value)),
            meterId: reservation.meterId,
            cost,
            externalId: reservation.externalId,
            // The component's own delete: an erasure and the retention period reach the text by it.
            remove: await createFunctionHandle(pts.component.lib.deleteStream),
          })
        }
        catch (error) {
          // Nobody was handed a stream to open, and no timer is armed yet: the credits go back here.
          if (definition.meter !== false) await releaseMetered(ctx as never, reservation)
          throw error
        }
        // A stream that is started and never opened (the browser closed
        // before the HTTP call) gives its credits back, and can't be opened
        // from then on.
        await armRelease(ctx as never, reservation, streamId)
        return { streamId }
      }) as never,
    })

    // The unguessable stream id is the capability: `start` handed it to its caller.
    const body = fn.query('stream.body', {
      policy: { access: 'public' },
      args: { streamId: v.string() },
      returns: vStreamBody,
      handler: async (ctx, { streamId }) => {
        try {
          return await pts.getStreamBody(ctx as never, streamId as StreamId)
        }
        catch (error) {
          // A stream deleted since (its account erased, its text past its
          // retention) reads as failed, so a saved link to it breaks no page.
          if (await ctx.runQuery(pts.component.lib.getStreamStatus, { streamId: streamId as StreamId }) !== 'error') throw error
          return { text: '', status: 'error' as const }
        }
      },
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
    // A stream that will not run ends here, so a page that follows it stops waiting.
    const refuse = async (status: number, message: string) => {
      await ctx.runMutation(pts.component.lib.setStreamStatus, { streamId: streamId as StreamId, status: 'error' })
      return new Response(message, { status, headers })
    }
    const expired = 'Stream expired: its credits went back before it was opened'
    if (row?.status === 'released') return await refuse(410, expired)
    if (!row || row.status !== 'reserved') {
      return new Response('Unknown or finished stream', { status: 404, headers })
    }
    const definition = streamRegistry.get(row.name)
    if (!definition) {
      return new Response('Unknown stream handler', { status: 404, headers })
    }
    // One dispatch runs the model per reservation: the claim is one
    // transaction, so a second POST of the same stream id (a retry, a
    // replay) loses it here, before any model call. So does one opened
    // after its credits went back: nothing would pay for it.
    const claim = await ctx.runMutation(requests.claimRequest, { streamId })
    if (claim === 'expired') return await refuse(410, expired)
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

    const release = async () => {
      // An unmetered stream keeps its cost on the row, but the budget never counted it.
      if (definition.meter !== false) await releaseMetered(ctx as never, reservation)
      await ctx.runMutation(requests.markReleased, { streamId })
    }
    // AI may have been paused since `start`.
    try {
      await refuseAi(ctx)
    }
    catch (error) {
      await release()
      const refusal = getBackendError(error)
      if (!refusal) throw error
      return await refuse(503, refusal.code)
    }
    const settle = async (result: unknown, calls: readonly ModelCall[]) => {
      try {
        if (definition.meter !== false) {
          await closeSpend(ctx as never, usage, reservation, {
            finalAmount: finalizeCost(definition.cost, result, usage, calls),
          })
        }
        await ctx.runMutation(requests.markSettled, { streamId })
      }
      catch (error) {
        // `closeSpend` only throws when the spend was not recorded, and it
        // releases the reservation itself before rethrowing: the stream
        // cost nothing, and `markReleased` is the truth.
        logBackend('error', 'ai.stream_spend_lost', 'A stream was delivered but its spend could not be recorded; its reservation was released, so nobody was charged.', error)
        await ctx.runMutation(requests.markReleased, { streamId })
      }
    }

    // The streaming component hands back its response at once and runs the
    // writer behind it, so the run is settled from inside the writer, once
    // the handler is done: the response must not wait for it, and a settle
    // out here would run before the handler had made a single call. Settle
    // only a delivered stream; anything else releases (ingested provider
    // events cannot be un-ingested, so the charge happens strictly after
    // success). Should the action die mid-stream, neither runs, and the
    // hold the claim renewed lapses by itself.
    const response = await pts.stream(ctx, request, streamId as StreamId, async (streamCtx, _request, _id, append) => {
      // The model calls the handler makes, which a reported cost settles from.
      const calls: ModelCall[] = []
      let result: unknown
      let estimatedUsd: number | undefined
      try {
        const storeImage = imageStore(ctx, config.provenance, requests as unknown as ProvenanceRefs, { owner: usage.entityId, userId: usage.userId, calls, model: modelIdOf(definition.model ?? config.model) })
        result = await definition.handler(
          Object.assign(streamCtx, { usage, model: modelPicker(definition.model, calls), storeImage }) as never,
          jsonToConvex(JSON.parse(row.args) as JSONValue) as never,
          { append },
        )
        // A handler that returned after every model call failed (a
        // swallowed stream error) failed all the same.
        const failure = failedRun(calls)
        if (failure) throw failure
        estimatedUsd = creditsInUsd(definition.cost, row.cost)
      }
      catch (error) {
        await release()
        throw error
      }
      finally {
        // What its calls cost, done or failed: they were paid for either way.
        await recordCost(ctx, { userId: row.userId, owner: row.entityId }, calls, estimatedUsd)
      }
      await settle(result, calls)
    })

    for (const [key, value] of Object.entries(headers)) response.headers.set(key, value)
    return response
  })

  return { stream, httpHandler }
}
