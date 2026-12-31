import type { StorageId } from 'nuxt-convex-module/client'
import { readonly, ref, shallowRef, type Ref } from 'vue'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { type UploadApiRefs, useSendUpload } from '../utils/upload'

export type { UploadApiRefs } from '../utils/upload'

export interface UseUploadOptions {
  /** Called with the file's id once it is stored, before `upload` resolves. */
  onSuccess?: (storageId: StorageId, file: Blob) => void | Promise<void>
  /** Called with a refusal or a failure. A canceled upload is neither. */
  onError?: (error: BackendError, file: Blob) => void
  /** Override the injected `api.backend`. */
  api?: UploadApiRefs
}

export interface UseUploadReturn {
  /**
   * Send a file to storage. Resolves with its id, for your mutation to keep
   * (`storage.claim`), or `null` when it was refused, failed or canceled;
   * never rejects. Another call while one runs sends its file too, and
   * `progress` follows the later one.
   */
  upload: (file: Blob) => Promise<StorageId | null>
  /** `true` while a file is on its way. */
  isUploading: Readonly<Ref<boolean>>
  /** The last upload's progress, from 0 to 1. */
  progress: Readonly<Ref<number>>
  /** Why the last upload was refused or failed; `null` otherwise. */
  error: Readonly<Ref<BackendError | null>>
  /** The id of the last file stored, or `null`. */
  storageId: Readonly<Ref<StorageId | null>>
  /** Stop every upload in flight. */
  cancel: () => void
  /** Forget the last upload: `progress`, `error` and `storageId`. */
  reset: () => void
}

/**
 * Send a file to storage from a page, with its progress and a way to stop
 * it: a file of any size, straight from the browser. The upload belongs to
 * the signed-in account that sent it, and nothing keeps it until your
 * mutation does, with `storage.claim`; an upload nobody claims goes after a
 * day. A file over `maxSize` is refused before it is sent.
 *
 * For a field with a label, a picker and its words, use `<UploadField>`;
 * for many files at once, `useUploadQueue`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const attachFile = useMutation(api.strips.attachFile)
 * const { upload, isUploading, progress, error } = useUpload()
 *
 * async function onPick(event: Event) {
 *   const file = (event.target as HTMLInputElement).files?.[0]
 *   const fileId = file && await upload(file)
 *   if (fileId) await attachFile({ id: props.id, fileId })
 * }
 * </script>
 * ```
 */
export function useUpload(options: UseUploadOptions = {}): UseUploadReturn {
  const send = useSendUpload('useUpload', options.api)
  const isUploading = ref(false)
  const progress = ref(0)
  const error = shallowRef<BackendError | null>(null)
  const storageId = shallowRef<StorageId | null>(null)
  const inFlight = new Set<AbortController>()
  let latest: AbortController | undefined

  async function upload(file: Blob): Promise<StorageId | null> {
    const controller = latest = new AbortController()
    const { signal } = controller
    inFlight.add(controller)
    isUploading.value = true
    progress.value = 0
    error.value = null
    try {
      const stored = await send(file, {
        signal,
        onProgress: (value) => {
          if (latest === controller) progress.value = value
        },
      }) as StorageId
      storageId.value = stored
      await options.onSuccess?.(stored, file)
      return stored
    }
    catch (caught) {
      if (signal.aborted) return null
      const failure = failureOf(caught)
      error.value = failure
      options.onError?.(failure, file)
      return null
    }
    finally {
      inFlight.delete(controller)
      isUploading.value = inFlight.size > 0
    }
  }

  return {
    upload,
    isUploading: readonly(isUploading),
    progress: readonly(progress),
    error,
    storageId,
    cancel: () => {
      for (const controller of inFlight) controller.abort()
    },
    reset: () => {
      progress.value = 0
      error.value = null
      storageId.value = null
    },
  }
}
