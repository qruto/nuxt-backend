---
title: Query and update data
description: "Read live data in Vue with useQuery, write with useMutation, and show a change before the server answers. Also call actions, load long lists a page at a time, search, and show when the connection drops."
kind: how-to
capability: data
demo: true
api: /docs/reference/api/data
playground: /playground/strips
navigation:
  title: Query and update
  icon: i-pixelarticons-zap
---

A page calls your backend functions through composables, and what it reads stays up to date by itself. Functions come in three kinds, and each has its own composable:

| Function | What it's for | Call it with |
|---|---|---|
| Query | Reading. The page updates by itself when the data changes. | `useQuery` |
| Mutation | Writing. All of its writes are saved, or none. | `useMutation` |
| Action | Calling other services, such as another API. | `useAction` |

This page lists a workspace's strips, and has a button that adds one:

```vue [app/pages/strips/index.vue]
<script setup lang="ts">
import { api } from '#backend/api'

definePageMeta({ auth: { workspace: true } })

const { isAuthenticated } = useAuth()
const strips = useQuery(api.strips.list, () => (isAuthenticated.value ? {} : 'skip'))
const create = useMutation(api.strips.create)
</script>

<template>
  <button type="button" @click="create({ title: 'A new strip' })">Add a strip</button>
  <p v-if="strips === undefined" role="status">Loading strips…</p>
  <ul v-else>
    <li v-for="strip in strips" :key="strip._id">{{ strip.title }}</li>
  </ul>
</template>
```

Add a strip, and the list shows it in every open tab. There is nothing to refetch. The functions are the ones from [Your data](/docs/build/data/your-data), and the composables are auto-imported.

::demo-counter
::

## Read with `useQuery`

`useQuery(query, args)` returns a ref of the result. It is `undefined` until the first answer arrives, so you can tell "loading" from "nothing".

- **Arguments can change.** Pass a getter or a ref, and the query follows it.
- **`'skip'` pauses it,** for example until the person has picked something.

```vue [app/components/StripDetail.vue]
<script setup lang="ts">
import { api } from '#backend/api'
import type { Id } from '#backend/dataModel'

const selected = ref<Id<'strips'> | null>(null)
const strip = useQuery(api.strips.get, () => (selected.value ? { id: selected.value } : 'skip'))
</script>
```

### Signed-in reads

**Skip a `user`, `member` or `admin` query until `useAuth().isAuthenticated` is `true`,** as in the first example. When a page loads, the session is known a moment before the connection to the backend is signed in. A query sent in that moment is refused as `unauthenticated`. The package's own composables already wait.

**[`useAsyncQuery`](/docs/build/data/read-write/server-rendering) on a server-rendered page needs no such guard:** the server reads as the signed-in person. Don't add one there: `isAuthenticated` is `false` on the server, which would then read nothing. A page that renders only in the browser (`ssr: false`) does need the same `'skip'`. Without it, `unauthenticated` shows for a moment before the data.

### When a query fails

`useQuery` throws, so the page shows the nearest error boundary. To handle the error yourself, use `useQuery_experimental`, which puts it in the result:

```vue [app/components/StripList.vue]
<script setup lang="ts">
import { api } from '#backend/api'

const { isAuthenticated } = useAuth()
const result = useQuery_experimental({
  query: api.strips.list,
  args: () => (isAuthenticated.value ? {} : 'skip'),
})
</script>

<template>
  <p v-if="result.status === 'error'" role="alert">{{ getBackendError(result.error)?.message ?? 'Could not load your strips.' }}</p>
  <ul v-else-if="result.status === 'success'">
    <li v-for="strip in result.data" :key="strip._id">{{ strip.title }}</li>
  </ul>
</template>
```

[Handle errors](/docs/build/data/read-write/errors) explains `getBackendError`.

### Several queries at once

Two `useQuery` calls are fine on one page. Use `useQueries` only when the number of queries changes while the page is open, such as one per open panel. It takes an object of `{ query, args }` and returns a ref with the same keys. Each value is a result, `undefined` while it loads, or an `Error`.

## Write with `useMutation`

`useMutation(mutation)` returns a function. It resolves with what the mutation returns, and rejects when the mutation is refused:

```vue [app/components/RenameStrip.vue]
<script setup lang="ts">
import { api } from '#backend/api'
import type { Id } from '#backend/dataModel'

const props = defineProps<{ id: Id<'strips'>, title: string }>()
const title = ref(props.title)
const error = ref('')
const rename = useMutation(api.strips.rename)

async function save() {
  error.value = ''
  try {
    await rename({ id: props.id, title: title.value })
  }
  catch (cause) {
    error.value = getBackendError(cause)?.message ?? 'Something went wrong. Try again.'
  }
}
</script>

<template>
  <form @submit.prevent="save">
    <label>Title <input v-model="title"></label>
    <button type="submit">Save</button>
    <p v-if="error" role="alert">{{ error }}</p>
  </form>
</template>
```

### Show a change right away

An optimistic update changes what the page shows before the server answers. If the mutation fails, the change is undone by itself:

```ts
const rename = useMutation(api.strips.rename).withOptimisticUpdate((store, { id, title }) => {
  const strips = store.getQuery(api.strips.list, {})
  if (!strips) return
  store.setQuery(api.strips.list, {}, strips.map(strip => (strip._id === id ? { ...strip, title } : strip)))
})
```

Build new arrays and objects, as here. Don't change the ones you were given.

## Call an action

An action can call other services. It has no database of its own: it reads and writes through `ctx.runQuery` and `ctx.runMutation`. Call it like a mutation:

```ts
const translate = useAction(api.titles.translate)
await translate({ text: 'Good morning', to: 'de' })
```

An action isn't undone when it fails halfway, and it isn't tried again by itself. For work that must finish, use a [workflow](/docs/build/data/jobs/workflows). To charge credits for a call, make it a [metered action](/docs/build/ai/metered-actions). To avoid paying twice for the same answer, [cache it](/docs/build/data/jobs#cache-an-action).

## Pagination

Load a long list a page at a time. The query takes `paginationOpts` and returns one page:

```ts [backend/strips.ts]
import { paginationOptsValidator, paginationResultValidator } from 'convex/server'

export const listPaginated = member.query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(strip),
  handler: async (ctx, { paginationOpts }) => ctx.db.query('strips')
    .withIndex('by_workspace', q => q.eq('workspaceId', ctx.workspace.id))
    .order('desc')
    .paginate(paginationOpts),
})
```

On the page, `usePaginatedQuery` loads the first 20 rows, and `loadMore` adds the next 20:

```vue [app/components/AllStrips.vue]
<script setup lang="ts">
import { api } from '#backend/api'

const { isAuthenticated } = useAuth()
const { results, status, loadMore } = usePaginatedQuery(
  api.strips.listPaginated,
  () => (isAuthenticated.value ? {} : 'skip'),
  { initialNumItems: 20 },
)
</script>

<template>
  <p v-for="strip in results" :key="strip._id">{{ strip.title }}</p>
  <button v-if="status !== 'Exhausted'" type="button" :disabled="status !== 'CanLoadMore'" @click="loadMore(20)">Load more</button>
</template>
```

`status` is `'LoadingFirstPage'`, `'CanLoadMore'`, `'LoadingMore'` or `'Exhausted'`. Every page you loaded stays live. A failed query throws here too; `usePaginatedQuery_experimental` keeps the error in the result.

To have the first page in the HTML, use [`useAsyncPaginatedQuery`](/docs/build/data/read-write/server-rendering#render-a-long-list).

## Search

To find rows by the words in a text field, add a search index to the table:

```ts [backend/schema.ts]
strips: defineTable({
  workspaceId: v.string(),
  authorId: v.string(),
  title: v.string(),
})
  .index('by_workspace', ['workspaceId'])
  .index('by_author', ['authorId'])
  .searchIndex('search_title', { searchField: 'title', filterFields: ['workspaceId'] }),
```

`filterFields` are the fields a search can be limited by. Then search with `search` from `nuxt-backend/data`. TypeScript checks the names of your index and fields as you type:

```ts [backend/strips.ts]
import { search } from 'nuxt-backend/data'

export const find = member.query({
  args: { query: v.string() },
  returns: v.array(strip),
  handler: async (ctx, { query }) => search(ctx, 'strips')
    .withSearchIndex('search_title')
    .search('title', query)
    .eq('workspaceId', ctx.workspace.id)
    .take(20),
})
```

On the page, `useSearch` waits until the person stops typing, and keeps the results live:

```vue [app/components/FindStrips.vue]
<script setup lang="ts">
import { api } from '#backend/api'

const term = ref('')
const { results, isLoading, error } = useSearch(api.strips.find, term)
</script>

<template>
  <label>Find a strip <input v-model="term" type="search"></label>
  <p v-if="error" role="alert">{{ error.message }}</p>
  <p v-else-if="isLoading" role="status">Searching…</p>
  <ul>
    <li v-for="strip in results" :key="strip._id">{{ strip.title }}</li>
  </ul>
</template>
```

`useSearch` works with any query that takes `{ query: string }`. An empty field sends nothing and gives an empty list. It waits 200 ms after the last key: change that with `debounce`, and pass other arguments of your query in `args`.

Convex matches whole words, and the beginning of the last one. The best matches come first, and one search reads at most 1,024 rows ([limits](https://docs.convex.dev/search/text-search#limits)).

For data that everyone may read, `backend.search.define` writes the whole query for you. The function it makes takes `{ query, limit }`:

```ts [backend/posts.ts]
import { backend } from './backend'

export const searchPosts = backend.search.define({
  table: 'posts',
  index: 'search_body',
  field: 'body',
  access: 'public',
})
```

Without `access: 'public'`, only people who are signed in can call it. It returns 20 rows, or the number you set as `limit`. A call may ask for up to 100.

::warning
It searches the whole table and returns complete rows. `access` says who may call it, not which rows they see. Never use it for data that belongs to a person or a workspace.
::

## When the connection drops

The client reconnects by itself. Changes made meanwhile wait in the browser and are sent when it is back. If the person closes the tab first, the browser asks them to confirm.

The packaged pages already tell people with `<ConnectionStatus>`. In a layout of your own, add it once:

```vue [app/layouts/default.vue]
<template>
  <div>
    <slot />
    <ConnectionStatus />
  </div>
</template>
```

It shows nothing while the connection is up. Otherwise it says one of these, with the number of changes waiting, if there are any:

- "Reconnecting…", after 1.5 seconds without a connection. `delay` sets the wait.
- "You're offline.", at once.

The `connection` [labels](/docs/build/ui/customize/labels#the-groups) change its words. For your own design, its slot gives you `status` and `pendingChanges`.

::demo-connection
::

`useConnectionState()` has the raw state, such as `isWebSocketConnected`. Use it only in the browser, inside `<ClientOnly>`: on the server it would open a connection.

## Call a function once

For a single call outside `<script setup>`, take the client. It has `query`, `mutation` and `action`:

```ts
const backend = useBackendClient()
const strips = await backend.query(api.strips.list, {})
```

The [client reference](/docs/reference/nuxt#backend-client) lists the rest. Server routes have no client: use the [server helpers](/docs/build/data/read-write/server-rendering#call-the-backend-from-a-nitro-route).

## Related

- [Render data on the server](/docs/build/data/read-write/server-rendering): pages that arrive with their data.
- [Handle errors](/docs/build/data/read-write/errors): why a call was refused.
- [Protect backend functions](/docs/build/auth/access#protect-backend-functions): who may call what.
- [Keep counts and sums](/docs/build/data/read-write/aggregates): numbers without reading every row.
- [Composables](/docs/reference/nuxt/composables): the full reference.
