---
title: Nuxt app
description: "What the module adds to your Nuxt app beside its composables: the server utilities, the backend client for one-off calls, and the #backend import aliases."
kind: reference
capability: tools
navigation:
  title: Overview
  icon: i-pixelarticons-terminal
---

The module adds four things to your app. Two have pages of their own: every [composable](/docs/reference/nuxt/composables) with its signature, and the [conventions](/docs/reference/nuxt/conventions) they all follow. This page covers the other two: the calls your server code and your one-off code make, and the `#backend` import aliases.

## Server utilities

The module auto-imports a few helpers in `server/` and in your server routes, so the app's server can call the backend for a request. The fetch and preload helpers are the base module's, and have the same names as those of the official `convex/nextjs`. `backendAuth` is the package's: the same calls, made as the signed-in person.

There are no helpers for writing agent tools yet. They come in a later release, with the MCP (Model Context Protocol) endpoint for the people who use your app ([Roadmap](/docs/start/roadmap)).

### Fetch and preload

The first three run one function and return its result. `preloadQuery` reads a query for a page to keep live, and `preloadedQueryResult` gives the value it read:

```ts
function fetchQuery<Q extends FunctionReference<'query'>>(
  query: Q, ...args: ArgsAndOptions<Q, NuxtConvexOptions>      // (args?, options?)
): Promise<FunctionReturnType<Q>>

function fetchMutation<M extends FunctionReference<'mutation'>>(
  mutation: M, ...args: ArgsAndOptions<M, NuxtConvexOptions>
): Promise<FunctionReturnType<M>>

function fetchAction<A extends FunctionReference<'action'>>(
  action: A, ...args: ArgsAndOptions<A, NuxtConvexOptions>
): Promise<FunctionReturnType<A>>

function preloadQuery<Q extends FunctionReference<'query'>>(
  query: Q, ...args: ArgsAndOptions<Q, NuxtConvexOptions>
): Promise<Preloaded<Q>>

function preloadedQueryResult<Q extends FunctionReference<'query'>>(preloaded: Preloaded<Q>): FunctionReturnType<Q>

interface NuxtConvexOptions {
  token?: string  // a JWT, for an authenticated call
  url?: string    // defaults to the resolved backend URL
}
```

### `backendAuth(event)`

The signed-in caller's backend client for one request. It is the base module's `convexAuth(event)`, with error reports: a call that fails with a crash or an `unavailable` refusal is [reported](/docs/operate/monitoring#what-gets-reported) with the function it ran. It takes the event that `defineEventHandler` passes, from `nuxt/server` or the auto-imported one, or `useRequestEvent()` during server rendering:

```ts [server/api/stories.get.ts]
import { defineEventHandler } from 'nuxt/server'
import { api } from '#backend/api'

export default defineEventHandler(async (event) => {
  const { fetchAuthQuery } = backendAuth(event)
  return fetchAuthQuery(api.stories.list)
})
```

It returns these calls:

```ts
function backendAuth(event: ConvexBetterAuthEvent, opts?: GetTokenOptions & { convexSiteUrl?: string }): AuthedCalls
// ConvexBetterAuthEvent: the event a Nuxt server route or middleware receives

interface AuthedCalls { // a name for this page only
  getToken(): Promise<string | undefined>
  isAuthenticated(): Promise<boolean>
  handler(): Promise<Response>
  preloadAuthQuery<Q extends FunctionReference<'query'>>(query: Q, args?: Q['_args']): Promise<Preloaded<Q>>
  fetchAuthQuery<Q extends FunctionReference<'query'>>(query: Q, args?: Q['_args']): Promise<FunctionReturnType<Q>>
  fetchAuthMutation<M extends FunctionReference<'mutation'>>(mutation: M, args?: M['_args']): Promise<FunctionReturnType<M>>
  fetchAuthAction<A extends FunctionReference<'action'>>(action: A, args?: A['_args']): Promise<FunctionReturnType<A>>
}
```

The token is fetched once per request: every `backendAuth(event)` for the same request shares it through `event.context`. With the `jwtCache` option, the token comes from a cookie instead, and `isAuthenticated()` makes one request to check it before it answers `true`.

::tip
For server rendering and preloading, see [Render data on the server](/docs/build/data/read-write/server-rendering).
::

## Backend client

`useBackendClient()` returns the backend client, which is also `useNuxtApp().$convex`. Its class is the base module's `ConvexVueClient`. Use the composables in most of your code, and the client for a one-off call, such as one in an event handler.

```ts
class ConvexVueClient {
  query<Q extends FunctionReference<'query'>>(query: Q, ...args: OptionalRestArgs<Q>): Promise<FunctionReturnType<Q>>

  mutation<M extends FunctionReference<'mutation'>>(
    mutation: M, ...args: ArgsAndOptions<M, VueMutationOptions<FunctionArgs<M>>>
  ): Promise<FunctionReturnType<M>>

  action<A extends FunctionReference<'action'>>(action: A, ...args: OptionalRestArgs<A>): Promise<FunctionReturnType<A>>

  watchQuery<Q extends FunctionReference<'query'>>(query: Q, ...args: OptionalRestArgs<Q>): Watch<FunctionReturnType<Q>>

  connectionState(): ConnectionState
  subscribeToConnectionState(cb: (state: ConnectionState) => void): () => void

  setAuth(fetchToken: AuthTokenFetcher, onChange?: (isAuthenticated: boolean) => void): void
  clearAuth(): void

  close(): Promise<void>
}
```

::warning
There is no server-side `$convex` injection. In Nitro routes and other server code, use the [server utilities](#server-utilities) (`fetchQuery`, `fetchMutation`, …) instead.
::

## Import aliases

The module registers `#backend` import aliases for both **Vite** and **Nitro**, pointing at your Convex functions directory (`backend/` or `convex/`) and its [generated files](https://docs.convex.dev/generated-api/).

```ts
import { api, internal, components } from '#backend/api'
import { query, mutation, action } from '#backend/server'
import type { Doc, Id } from '#backend/dataModel'
```

| Alias | Resolves to | Exports |
|---|---|---|
| `#backend` | your Convex functions dir (`backend/` or `convex/`) | your function files, by path |
| `#backend/api` | `_generated/api` | `api`, `internal`, `components` |
| `#backend/server` | `_generated/server` | `query`, `mutation`, `action`, `*Ctx`, … |
| `#backend/dataModel` | `_generated/dataModel` | `DataModel`, `Doc`, `Id`, `TableNames` |
| `#backend/_generated` | `_generated` (long form) | any generated file |

The short aliases of `_generated` resolve to the same files as `#backend/_generated/*`, so you can use either.

::warning
`#backend/api`, `#backend/server` and `#backend/dataModel` always resolve to the generated files. They hide a function file of yours named `api.ts`, `server.ts` or `dataModel.ts`, so give such a file another name.
::

### Files of the package

Four more aliases point into the package, for the UI you write or [eject](/docs/build/ui/customize#eject):

| Alias | Exports | Stable |
|---|---|---|
| `#backend/headless` | [Each component's own composable](/docs/reference/nuxt/composables#headless-composables), such as `usePricingTable` | Yes |
| `#backend/a11y` | [The accessibility helpers](/docs/build/ui/customize/parts#build-on-the-composables) of the packaged components | Yes |
| `#backend/parts` | [The props type of each part](/docs/reference/components/parts) | Yes |
| `#backend/runtime/*` | The files an ejected copy imports | The alias only. The files behind it may move or change in any release |

Don't import from `#backend/runtime` in code of your own. If an ejected file stops working after an upgrade, `npx nuxt-backend upgrade --diff <name>` shows the imports the original has now.
