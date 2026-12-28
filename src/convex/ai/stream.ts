import { httpActionGeneric, type GenericActionCtx, type GenericDataModel } from 'convex/server'
import { v, type PropertyValidators } from 'convex/values'
import type { StreamId } from '@convex-dev/persistent-text-streaming'
import type { Reservation } from '../billing/types/records.js'
import type { Ai, MeteredStreamOptions, MeteredUsage } from './config.js'
import type { AiContext } from './context.js'
import type { AiMetering } from './metering.js'
import { failedRun, type ModelCall } from './models.js'
import { creditsInUsd, finalizeCost } from './pricing.js'
import { logBackend } from '../core/log.js'
import { vStreamBody } from './validators.js'

/**
 * Metered, persisted token streams: `start` reserves the credits, creates the
 * stream and arms the abandon timer; the HTTP dispatcher runs the registered
 * handler, then settles a delivered stream or releases an interrupted one.
 */
export function createStreams(
  { pts, requests, corsOrigin, streamRegistry, recordCost, fn }: AiContext,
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
        const streamId = await pts.createStream(ctx as never)
        await ctx.runMutation(requests.createRequest, {
          streamId,
          name: definition.name,
          entityId: reservation.entityId,
          userId: usage.userId,
          args: JSON.stringify(args),
          meterId: reservation.meterId,
          cost,
          externalId: reservation.externalId,
        })
        // A stream that is started and never delivered (the browser closed
        // before the HTTP call, or it died mid-flight) would otherwise hold its
        // credits until the TTL pruned the reservation — and a pruned
        // reservation is never re-credited, only re-synced.
        await armRelease(ctx as never, reservation)
        return { streamId }
      }) as never,
    })

    // The unguessable stream id is the capability: `start` handed it to its caller.
    const body = fn.query('stream.body', {
      policy: { access: 'public' },
      args: { streamId: v.string() },
      returns: vStreamBody,
      handler: async (ctx, { streamId }) => {
        return pts.getStreamBody(ctx as never, streamId as StreamId)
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
    if (!row || row.status !== 'reserved') {
      return new Response('Unknown or finished stream', { status: 404, headers })
    }
    const definition = streamRegistry.get(row.name)
    if (!definition) {
      return new Response('Unknown stream handler', { status: 404, headers })
    }
    // One dispatch runs the model per reservation: the claim is one
    // transaction, so a second POST of the same stream id (a retry, a
    // replay) loses it here, before any model call.
    if (!await ctx.runMutation(requests.claimRequest, { streamId })) {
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
    // timer `start` armed releases the reservation.
    const response = await pts.stream(ctx, request, streamId as StreamId, async (streamCtx, _request, _id, append) => {
      // The model calls the handler makes, which a reported cost settles from.
      const calls: ModelCall[] = []
      let result: unknown
      let estimatedUsd: number | undefined
      try {
        result = await definition.handler(
          Object.assign(streamCtx, { usage, model: modelPicker(definition.model, calls) }) as never,
          JSON.parse(row.args) as never,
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
