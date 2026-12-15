---
title: Files
description: "Let people upload photos and files, keep each one with the row it belongs to, give it an end, and know what is cleaned up for you: forgotten uploads, and everything a deleted account leaves behind."
kind: how-to
capability: data
navigation:
  title: Files
  icon: i-lucide-folder-up
---

Your app can keep files that people upload, next to your data. Every file is checked on the server: its size, and what it really is. Photos lose their location data. Each file has an owner, so only the right people can open it.

There is nothing to switch on: `backend.storage` is ready in a new app, and accepts PNG, JPEG and WebP images of up to 10 MB. [Accept checked uploads](/docs/build/data/files/checked-uploads) changes those rules.

## Store a photo with its row

Add a field for the file's id to your table. It is a plain string:

```ts [backend/schema.ts]
strips: defineTable({
  workspaceId: v.string(),
  authorId: v.string(),
  title: v.string(),
  photoId: v.optional(v.string()),
})
```

Send the photo to a mutation of yours. `backend.storage.store` checks it and keeps it:

```ts [backend/strips.ts]
import { backendError } from 'nuxt-backend/server'
import { v } from 'convex/values'
import { backend, member } from './backend'

export const setPhoto = member.mutation({
  args: { id: v.id('strips'), photo: v.bytes() },
  returns: v.null(),
  handler: async (ctx, { id, photo }) => {
    const strip = await ctx.db.get('strips', id)
    if (strip?.workspaceId !== ctx.workspace.id) throw backendError('forbidden', { reason: 'other_workspace' })
    const { storageId } = await backend.storage.store(ctx, photo, { userId: ctx.user.id, workspaceId: ctx.workspace.id })
    await backend.storage.release(ctx, strip.photoId) // the photo it replaces
    await ctx.db.patch('strips', id, { photoId: storageId })
    return null
  },
})
```

```vue [app/components/StripPhoto.vue]
<script setup lang="ts">
import { api } from '#backend/api'
import type { Id } from '#backend/dataModel'

const props = defineProps<{ id: Id<'strips'>, photoId?: string }>()
const setPhoto = useMutation(api.strips.setPhoto)
const error = ref('')

async function pick(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  error.value = ''
  try {
    await setPhoto({ id: props.id, photo: await file.arrayBuffer() })
  }
  catch (cause) {
    error.value = getBackendError(cause)?.message ?? 'Could not keep that photo. Try another one.'
  }
}
</script>

<template>
  <StorageImage v-if="photoId" :get-url="api.backend.getFileUrl" :storage-id="photoId" alt="The strip's photo" width="320" />
  <label>Photo <input type="file" accept="image/png,image/jpeg,image/webp" @change="pick"></label>
  <p v-if="error" role="alert">{{ error }}</p>
</template>
```

The file and the row are saved together. If either is refused, neither is kept.

A function call can carry up to 16 MiB. For larger files, a progress bar or a ready-made field, use an [upload URL](/docs/build/data/files/checked-uploads#upload-a-large-file).

## Who owns a file

| You store it with | Who can open it | Deleted with |
|---|---|---|
| `{ userId }` | That person. | Their account. |
| `{ userId, workspaceId }` | Every member of the workspace. | The workspace. It stays when the uploader leaves. |

`api.backend.getFileUrl` follows these rules, and gives everyone else `null`.

## Release and expire

Convex keeps a file until something deletes it. When a row lets go of a file, release it in the same mutation:

```ts [backend/strips.ts]
export const remove = member.mutation({
  args: { id: v.id('strips') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const strip = await ctx.db.get('strips', id)
    if (strip?.workspaceId !== ctx.workspace.id) throw backendError('forbidden', { reason: 'other_workspace' })
    await backend.storage.release(ctx, strip.photoId)
    await ctx.db.delete('strips', id)
    return null
  },
})
```

`release` deletes the file and makes room in the [quota](/docs/build/data/files/checked-uploads#set-the-rules). It does nothing when there is no file, so you don't have to check.

To delete a file later, give it an end:

```ts
import { DAY } from 'nuxt-backend/server'

await backend.storage.expire(ctx, strip.photoId, Date.now() + 30 * DAY)
```

The file is deleted within an hour of that time. Until then it can be opened as before. Call `expire` again to move the end, or with `null` to keep the file.

::warning
`release` and `expire` don't check who is calling. Give them an id from a row you have checked, never one that the page sent.
::

## What is cleaned up for you

- **Forgotten uploads.** A file that was uploaded but never kept is deleted after a day.
- **Files that failed the check** are deleted at once.
- **A deleted account.** Its files go too, and so do those of its personal workspace and of any workspace where the person was the only member. A shared workspace keeps its files.
- **A data export** includes the person's files ([Export and delete an account](/docs/build/auth/accounts/data)).

This covers only files kept with `backend.storage`. Files you store with Convex's own `ctx.storage` are yours to delete, export and protect.

A row that still points to a deleted file gets `null` instead of a URL, and `<StorageImage>` shows its `missing` slot.

## Test it

```ts [backend/strips.test.ts]
import { readFile } from 'node:fs/promises'
import { asUser, backendTest } from 'nuxt-backend/test'
import { expect, test } from 'vitest'
import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'

const testApp = backendTest(schema, import.meta.glob('./**/*.ts'))

test('deleting a strip deletes its photo', async () => {
  const author = await asUser(testApp())
  const id = await author.mutation(api.strips.create, { title: 'Monday' })
  const png = new Uint8Array(await readFile(new URL('./fixtures/photo.png', import.meta.url))).buffer
  await author.mutation(api.strips.setPhoto, { id, photo: png })
  const { photoId } = (await author.query(api.strips.get, { id }))!
  await author.mutation(api.strips.remove, { id })
  expect(await author.query(api.backend.getFileUrl, { storageId: photoId as Id<'_storage'> })).toBeNull()
})
```

Put a small image in `backend/fixtures/photo.png` first.

## In this section

::card-group
  :::card{icon="i-lucide-file-check" title="Accept checked uploads" to="/docs/build/data/files/checked-uploads"}
  Sizes, types and quotas, large files, the ready-made field, and phone photos.
  :::

  :::card{icon="i-lucide-image" title="Show images" to="/docs/build/data/files/images"}
  The right size for each page, and links that stop working after a while.
  :::

  :::card{icon="i-lucide-link" title="Share by link" to="/docs/build/data/files/share-links"}
  A public page for one row, that its owner can turn on and off.
  :::
::

## Related

- [Keep content safe](/docs/build/ai/content-safety): check what an uploaded image shows.
- [Delete old data on a schedule](/docs/build/data/retention): rows that take their files with them.
- [Convex](/docs/build/data/convex#costs-and-limits): what storage and bandwidth cost.
