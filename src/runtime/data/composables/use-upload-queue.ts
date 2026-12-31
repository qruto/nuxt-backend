import type { StorageId } from 'nuxt-convex-module/client'
import { computed, type ComputedRef, readonly, ref, toRaw, type Ref } from 'vue'
import { type BackendError, failureOf, isTransient } from '../../core/utils/backend-error'
import { type UploadApiRefs, useSendUpload } from '../utils/upload'

/** Where a queued file is: waiting its turn, on its way, done, or refused or failed. */
export type UploadItemStatus = 'pending' | 'uploading' | 'success' | 'error'

/** The step an `uploading` item is on: your `prepare`, the transfer, or your `after`. */
export type UploadItemStage = 'prepare' | 'upload' | 'after'

/** One file in the queue. `TData` is what `enqueue` was given with it. */
export interface UploadQueueItem<TData = undefined> {
  /** The item's id in the queue, not the file's. */
  id: string
  /** The file as it was queued. */
  file: Blob
  status: UploadItemStatus
  /** The step an `uploading` item is on, else `null`. */
  stage: UploadItemStage | null
  /** How much of it was sent, from 0 to 1. */
  progress: number
  /** The file's id once it is stored, else `null`. An item that failed in `after` keeps it. */
  storageId: StorageId | null
  /** Why the item was refused or failed, else `null`. */
  error: BackendError | null
  /** Whether `error` is a refusal, which the same file would meet again, rather than a failure `retry` may mend. */
  refused: boolean
  /** What `prepare` returned, which is what is sent; `null` before it ran, or without one. */
  prepared: Blob | null
  /** What `enqueue` was given with the file: a document's id, a position. */
  data: TData
}

export interface UseUploadQueueOptions<TData = undefined> {
  /** How many files go at once. Default 3. */
  concurrency?: number
  /**
   * Turn a queued file into what is sent, before its upload starts: shrink a
   * photo, re-encode it, strip its metadata. Runs once per item: a retry
   * sends what it returned. A refusal it throws (`backendError(…)`) is the
   * item's.
   */
  prepare?: (file: Blob, item: UploadQueueItem<TData>, signal: AbortSignal) => Blob | Promise<Blob>
  /**
   * Runs once the file is stored, before the item is done: call your
   * mutation that keeps it (`storage.claim`). A failure here retries this
   * step alone, with the same id; a refusal has the file sent again.
   */
  after?: (storageId: StorageId, item: UploadQueueItem<TData>, signal: AbortSignal) => unknown
  /** Called when an item is done, `after` included. */
  onItemSuccess?: (storageId: StorageId, item: UploadQueueItem<TData>) => void
  /** Called when an item was refused or failed: `item.refused` says which. */
  onItemError?: (error: BackendError, item: UploadQueueItem<TData>) => void
  /** Called each time the last item in flight settles and none waits, with every item. */
  onComplete?: (items: Array<UploadQueueItem<TData>>) => void
  /** Override the injected `api.backend`. */
  api?: UploadApiRefs
}

export interface UseUploadQueueReturn<TData = undefined> {
  /** Every item, in the order it was queued. */
  items: Readonly<Ref<Array<UploadQueueItem<TData>>>>
  /** Queue one file or several, which start on their own. `data` goes on each item of this call. */
  enqueue: (files: Blob | ArrayLike<Blob> | null | undefined, ...data: undefined extends TData ? [data?: TData] : [data: TData]) => void
  /** `true` while files go or wait for their turn. */
  isUploading: ComputedRef<boolean>
  /** The whole queue's progress, from 0 to 1. */
  progress: ComputedRef<number>
  /** How many files wait for their turn. */
  pendingCount: ComputedRef<number>
  /** How many files are on their way. */
  activeCount: ComputedRef<number>
  /** Stop the queue: files on their way go back to waiting (one in its `after` step finishes it), until `retry()` or `enqueue` starts it again. */
  cancel: () => void
  /** Take an item out, stopping it first when it is on its way. */
  remove: (id: string) => void
  /** Stop everything and empty the queue. */
  clear: () => void
  /** Try again one item that was refused or failed, or every one without an `id`, each from the step it stopped at. */
  retry: (id?: string) => void
}

let created = 0

/** The files of `enqueue`'s argument, as a list. */
const filesOf = (files: Blob | ArrayLike<Blob> | null | undefined): Blob[] =>
  files ? files instanceof Blob ? [files] : Array.from(files) : []

/**
 * Send many files to storage, a few at a time, each with its own progress,
 * outcome and retry. Give your steps on either side of the transfer:
 * `prepare` shrinks a photo first, `after` keeps the stored file with your
 * mutation (`storage.claim`). An item says whether the deployment `refused`
 * it or it failed on the way, which {@link UseUploadQueueReturn.retry}
 * resumes where it stopped.
 *
 * `enqueue(files, data)` puts your own data on the items it queues, as
 * `item.data`, so each step knows what a file is for: type it with
 * `useUploadQueue<{ albumId: Id<'albums'> }>(…)`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const addPhoto = useMutation(api.albums.addPhoto)
 * const { items, enqueue, retry } = useUploadQueue({
 *   prepare: preparePhoto,
 *   after: fileId => addPhoto({ id: props.albumId, fileId }),
 * })
 * </script>
 *
 * <template>
 *   <input type="file" multiple @change="enqueue(($event.target as HTMLInputElement).files)">
 *   <p v-for="item in items" :key="item.id">
 *     {{ item.error?.message ?? `${Math.round(item.progress * 100)}%` }}
 *   </p>
 * </template>
 * ```
 */
export function useUploadQueue<TData = undefined>(options: UseUploadQueueOptions<TData> = {}): UseUploadQueueReturn<TData> {
  type Item = UploadQueueItem<TData>
  const send = useSendUpload('useUploadQueue', options.api)
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 3))
  const items = ref([]) as Ref<Item[]>
  /** Set by `cancel`: nothing starts until `enqueue` or `retry`. */
  const held = ref(false)
  /** What stops each item in flight, by its id. */
  const controllers = new Map<string, AbortController>()

  const counted = (status: UploadItemStatus) => computed(() => items.value.filter(item => item.status === status).length)
  const activeCount = counted('uploading')
  const pendingCount = counted('pending')
  const isUploading = computed(() => activeCount.value > 0 || (!held.value && pendingCount.value > 0))
  const progress = computed(() => items.value.length === 0 ? 0 : items.value.reduce((sum, item) => sum + item.progress, 0) / items.value.length)

  /** Start waiting items while there is room. */
  function pump() {
    if (held.value) return
    for (const item of items.value) {
      if (activeCount.value >= concurrency) break
      if (item.status === 'pending') void run(item)
    }
  }

  /** An item's steps, from the one it stopped at. */
  async function steps(item: Item, signal: AbortSignal): Promise<StorageId> {
    if (options.prepare && !item.storageId && !item.prepared) {
      item.stage = 'prepare'
      const prepared = await options.prepare(toRaw(item.file), item, signal)
      signal.throwIfAborted()
      item.prepared = prepared
    }
    if (!item.storageId) {
      item.stage = 'upload'
      // The blob itself: a request takes no reactive proxy of one.
      const stored = await send(toRaw(item.prepared ?? item.file), { signal, onProgress: value => (item.progress = value) })
      signal.throwIfAborted()
      item.storageId = stored as StorageId
    }
    if (options.after) {
      item.stage = 'after'
      await options.after(item.storageId, item, signal)
    }
    return item.storageId
  }

  async function run(item: Item) {
    const controller = new AbortController()
    controllers.set(item.id, controller)
    item.status = 'uploading'
    const { stored, failure } = await steps(item, controller.signal).then(
      stored => ({ stored, failure: null }),
      (caught: unknown) => ({ stored: null, failure: failureOf(caught) }),
    )
    // Taken out or stopped: `remove` and `cancel` left the item as it is to be.
    if (controller.signal.aborted) return
    item.error = failure
    item.refused = failure !== null && !isTransient(failure)
    end(item, failure ? 'error' : 'success')
    if (failure) options.onItemError?.(failure, item)
    else options.onItemSuccess?.(stored, item)
    pump()
    if (activeCount.value === 0 && pendingCount.value === 0) options.onComplete?.(items.value)
  }

  function end(item: Item, status: UploadItemStatus) {
    controllers.delete(item.id)
    item.stage = null
    item.status = status
  }

  function stop(id: string) {
    controllers.get(id)?.abort()
    controllers.delete(id)
  }

  /** Put an item back in line, keeping what its next run can use. */
  function requeue(item: Item) {
    // A refused file is sent anew: its stored copy is the one that was turned away.
    if (item.refused) item.storageId = null
    if (!item.storageId) item.progress = 0
    item.error = null
    item.refused = false
    end(item, 'pending')
  }

  function start() {
    held.value = false
    pump()
  }

  return {
    items: readonly(items) as Readonly<Ref<Item[]>>,
    enqueue: (files, ...[data]) => {
      items.value.push(...filesOf(files).map(file => ({
        id: `upload-${++created}`,
        file,
        status: 'pending' as const,
        stage: null,
        progress: 0,
        storageId: null,
        error: null,
        refused: false,
        prepared: null,
        data: data as TData,
      })))
      start()
    },
    isUploading,
    progress,
    pendingCount,
    activeCount,
    cancel: () => {
      held.value = true
      for (const item of items.value) {
        // `after` is a call to the deployment under way: it ends as it ends.
        if (item.status !== 'uploading' || item.stage === 'after') continue
        stop(item.id)
        requeue(item)
      }
    },
    remove: (id) => {
      stop(id)
      items.value = items.value.filter(item => item.id !== id)
      pump()
    },
    clear: () => {
      for (const item of items.value) stop(item.id)
      items.value = []
    },
    retry: (id) => {
      for (const item of items.value) {
        if (item.status === 'error' && (id === undefined || item.id === id)) requeue(item)
      }
      start()
    },
  }
}
