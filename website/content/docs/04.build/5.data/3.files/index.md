---
title: Files
description: "Let people upload photos and files, and keep each one with the row it belongs to. Show images in the right size, give out links that end, and know what is cleaned up for you."
kind: how-to
capability: data
navigation:
  title: Files
  icon: i-pixelarticons-files
---

Your app can keep files that people upload, next to your data. Every file is checked on the server: its size, and its type, which is read from its content. Photos lose their location data. Each file has an owner, so only the right people can open it.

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

Then send the photo to a mutation of yours. `backend.storage.store` checks it and keeps it:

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

This component sends the photo that the person picks. [`<StorageImage>`](#show-images) shows the one that is stored:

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

A function call can send up to 16 MiB. For larger files, a progress bar or a ready-made field, [upload it from the browser](/docs/build/data/files/checked-uploads#upload-a-large-file).

## Who owns a file

The owner you give to `store` decides who can open the file, and what deletes it:

| You store it with | Who can open it | Deleted with |
|---|---|---|
| `{ userId }` | That person. | Their account. |
| `{ userId, workspaceId }` | Every member of the workspace. | The workspace. It stays when the uploader leaves. |

`api.backend.getFileUrl` follows these rules, and gives everyone else `null`.

## Show images

`<StorageImage>` shows a file that the signed-in person may open:

```vue [app/components/StripPhoto.vue]
<script setup lang="ts">
import { api } from '#backend/api'

defineProps<{ photoId: string }>()
</script>

<template>
  <StorageImage :get-url="api.backend.getFileUrl" :storage-id="photoId" alt="The strip's photo" width="320">
    <p>Loading the photo…</p>
    <template #missing>
      <p>This photo is gone.</p>
    </template>
  </StorageImage>
</template>
```

The `missing` slot shows when the file was deleted, or when [the person may not open it](#who-owns-a-file). Other attributes go to the `<img>`. Write an `alt` that says what the picture shows, or `alt=""` if it is decoration.

### Resize for each page

Storage keeps the original, and doesn't resize. With [`@nuxt/image`](https://image.nuxt.com), your host does it, and the package connects the two:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['@nuxt/image', 'nuxt-backend'],
})
```

Return the file's URL from your own query. `fileUrl` doesn't check who is asking, so your query must:

```ts [backend/strips.ts]
import { v } from 'convex/values'
import { backend, member } from './backend'

export const cards = member.query({
  args: {},
  returns: v.array(v.object({ _id: v.id('strips'), title: v.string(), photoUrl: v.union(v.string(), v.null()) })),
  handler: async (ctx) => {
    const strips = await ctx.db.query('strips')
      .withIndex('by_workspace', q => q.eq('workspaceId', ctx.workspace.id))
      .order('desc')
      .take(50)
    return Promise.all(strips.map(async strip => ({
      _id: strip._id,
      title: strip.title,
      photoUrl: strip.photoId ? await backend.storage.fileUrl(ctx, strip.photoId) : null,
    })))
  },
})
```

```vue [app/components/StripCard.vue]
<script setup lang="ts">
defineProps<{ title: string, photoUrl: string | null }>()
</script>

<template>
  <NuxtImg v-if="photoUrl" provider="backend" :src="photoUrl" :alt="title" width="320" format="webp" loading="lazy" />
</template>
```

All the usual options of `<NuxtImg>` work, such as `sizes`, `fit` and `quality`. On Vercel the images count toward your [Vercel plan](/docs/ship/deploy/vercel). On other hosts, your own server resizes them. A fully static site has no server to do it, so show the original there.

::warning
The URL from `fileUrl` and `getFileUrl` works for everyone who has it, until the file is deleted. Give it only to people who may see the file. The host also keeps resized copies for a while after that. Show an image that must disappear at once with `<StorageImage>`.
::

### Serve a private file for a while

For a paid download, or a photo in a support chat, create a link that stops working after a time you set:

```ts [backend/strips.ts]
import { backendError, HOUR } from 'nuxt-backend/server'
import { v } from 'convex/values'
import { backend, member } from './backend'

export const downloadUrl = member.query({
  args: { id: v.id('strips') },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { id }) => {
    const strip = await ctx.db.get('strips', id)
    if (strip?.workspaceId !== ctx.workspace.id) throw backendError('forbidden', { reason: 'other_workspace' })
    return strip.photoId ? await backend.storage.signedUrl(ctx, strip.photoId, { ttl: HOUR }) : null
  },
})
```

`ttl` is one hour unless you set it, and seven days at most. The link works for at least that long, and up to half as long again. A page that stays open gets a new link in time when `ttl` is an hour or more. After that, or once the file is deleted, it answers 404.

- **An open page stays fresh.** A live query gets a new link before the old one ends. That works for a `ttl` of at least an hour and less than a day. With a `ttl` of a day or more, the link isn't renewed while the page is open.
- **A page with many images** loads each of them again every half `ttl`, when it gets a new link. Use a longer `ttl`, such as six hours.
- **Images, video and audio open in the page.** Every other type is downloaded, and so is an SVG, because it can contain scripts.
- **For a video, use a `ttl` of a day or more.** With a shorter one, the link is renewed while the video plays, and it starts again. People can skip ahead in it, in Safari too.
- **A file over 100 MB** can be played, but not downloaded in one piece. That is the limit of one answer on Convex (checked on 2026-12-31).
- **Don't use it with `<NuxtImg>` for secret images:** the resized copy can outlive the link.

### Check an image

Open a page with `<NuxtImg provider="backend" width="320">`, and find the image in the network panel of the browser. It should be much smaller than the original. Then call `downloadUrl` as a member of another workspace: it must be refused as `forbidden` ([Test backend functions](/docs/test/functions)).

## Release and expire

Convex keeps a file until something deletes it. When a row no longer uses a file, release it in the same mutation:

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

The package deletes files that nobody needs any more:

- **Forgotten uploads.** A file that was uploaded but never kept is deleted after a day.
- **Files that failed the check** are deleted at once.
- **A deleted account.** Its files go too, and so do those of its personal workspace and of any workspace where the person was the only member. A shared workspace keeps its files.

A person's [data export](/docs/build/auth/accounts/data) includes their files.

All of this covers only files kept with `backend.storage`. Files you store with Convex's own `ctx.storage` are yours to delete, export and protect.

A row that still points to a deleted file gets `null` instead of a URL, and `<StorageImage>` shows its `missing` slot.

## Test it

Put a small image in `backend/fixtures/photo.png`. This test stores it with a strip, deletes the strip, and checks that the photo is gone:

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

## In this section

::card-group
  :::card{icon="i-pixelarticons-image" title="Accept checked uploads" to="/docs/build/data/files/checked-uploads"}
  Sizes, types and quotas, large files, the ready-made field, and phone photos.
  :::

  :::card{icon="i-pixelarticons-cloud-upload" title="Keep large files in a bucket" to="/docs/build/data/files/large-files"}
  Video and other files over 8 MB, in Cloudflare R2 or Amazon S3.
  :::

  :::card{icon="i-pixelarticons-link" title="Share by link" to="/docs/build/data/files/share-links"}
  A public page for one row, that its owner can turn on and off.
  :::
::

## Related

- [Keep content safe](/docs/build/ai/content-safety): check what an uploaded image shows.
- [Delete old data on a schedule](/docs/build/data/retention): rows that take their files with them.
- [Convex](/docs/build/data/convex#costs-and-limits): what storage and bandwidth cost.
