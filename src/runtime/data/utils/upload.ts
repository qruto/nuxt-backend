import type { FunctionReference } from 'convex/server'
import { useConvex } from 'nuxt-convex-module/client'
import type { StartedUpload } from '../../../convex/data/storage'
import { missingFunction } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'

/** The upload functions `backend/backend.ts` deploys. */
export interface UploadApiRefs {
  startUpload?: FunctionReference<'mutation', 'public', { size: number, type?: string }, StartedUpload>
  finishUpload?: FunctionReference<'mutation', 'public', { uploadId: string, storageId?: string }, string>
}

/** How one file goes: stopped by `signal`, its share sent told to `onProgress`, from 0 to 1. */
export interface SendOptions {
  signal: AbortSignal
  onProgress: (progress: number) => void
}

/** Send one file to storage as the signed-in account's, and resolve with its id. */
export type SendUpload = (file: Blob, options: SendOptions) => Promise<string>

/**
 * The transfer behind `useUpload` and `useUploadQueue`: start the upload,
 * send the file where it says, finish it. Rejects with the deployment's
 * refusal, a failed request, or an `AbortError` once `signal` stopped it.
 *
 * @internal
 */
export function useSendUpload(caller: string, override?: UploadApiRefs): SendUpload {
  const api = useBackendNamespace<UploadApiRefs>('storage', caller, override)
  const client = useConvex()
  return async (file, { signal, onProgress }) => {
    const { startUpload, finishUpload } = api
    if (!startUpload || !finishUpload) throw missingFunction(startUpload ? 'finishUpload' : 'startUpload', `${caller}()`)
    const { uploadId, ...request } = await client.mutation(startUpload, { size: file.size, ...(file.type ? { type: file.type } : {}) })
    signal.throwIfAborted()
    const answer = await send(request, file, { signal, onProgress })
    onProgress(1)
    // Convex storage names the file it took; a bucket, sent a PUT, has nothing to say.
    const sent = request.method === 'POST' ? { storageId: (JSON.parse(answer) as { storageId: string }).storageId } : {}
    return client.mutation(finishUpload, { uploadId, ...sent })
  }
}

/** One request with the file as its body, and what it answered. An `XMLHttpRequest`, since `fetch` says nothing of a body's progress. */
function send({ url, method, headers }: Omit<StartedUpload, 'uploadId'>, file: Blob, { signal, onProgress }: SendOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    const abort = () => request.abort()
    const settled = (settle: () => void) => () => {
      signal.removeEventListener('abort', abort)
      settle()
    }
    signal.addEventListener('abort', abort, { once: true })
    request.open(method, url, true)
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value)
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total)
    }
    request.onload = settled(() => {
      if (request.status >= 200 && request.status < 300) resolve(request.responseText)
      else reject(new Error(`[nuxt-backend] The upload was answered with status ${request.status}.`))
    })
    request.onerror = settled(() => reject(new Error('[nuxt-backend] The upload lost its connection.')))
    request.onabort = settled(() => reject(new DOMException('[nuxt-backend] The upload was canceled.', 'AbortError')))
    request.send(file)
  })
}
