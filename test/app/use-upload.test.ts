import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { backendError } from '#hub/errors'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { useUpload } from '../../src/runtime/data/composables/use-upload'
import { useUploadQueue } from '../../src/runtime/data/composables/use-upload-queue'

// useUpload and useUploadQueue over the backend mock: each file is started,
// sent where the deployment says and finished, by the browser's request
// faked here. The queue holds files until there is room, picks up where one
// stopped, and tells a refusal from a failure.

let backend: MockBackend

/** The browser's upload requests, each ended by the test. */
class FakeUpload {
  static all: FakeUpload[] = []
  method = ''
  url = ''
  headers: Record<string, string> = {}
  body: unknown
  status = 0
  responseText = ''
  upload: { onprogress?: (event: { lengthComputable: boolean, loaded: number, total: number }) => void } = {}
  onload?: () => void
  onerror?: () => void
  onabort?: () => void
  open(method: string, url: string) {
    this.method = method
    this.url = url
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name] = value
  }

  abort() {
    this.onabort?.()
  }

  send(body: unknown) {
    this.body = body
    FakeUpload.all.push(this)
  }

  async answer(status = 200) {
    this.status = status
    this.responseText = JSON.stringify({ storageId: `sent-${FakeUpload.all.indexOf(this) + 1}` })
    this.onload?.()
    await flushPromises()
  }
}

const file = (name: string) => new File([name], `${name}.txt`, { type: 'text/plain' })

/** What a composable returns, called in a component as an app does. */
async function inSetup<T>(setup: () => T): Promise<T> {
  let result: T
  await mountSuspended(defineComponent({
    setup() {
      result = setup()
      return () => h('div')
    },
  }))
  return result!
}

beforeEach(() => {
  FakeUpload.all = []
  vi.stubGlobal('XMLHttpRequest', FakeUpload)
  backend = mockBackend({ user: {} })
  let started = 0
  backend.stub('backend:startUpload', () => ({ uploadId: `upload-${++started}`, url: 'https://files.test/put', method: 'POST', headers: { 'X-Kind': 'a' } }))
  backend.stub('backend:finishUpload', args => `kept-${(args as { storageId: string }).storageId}`)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useUpload', () => {
  it('sends a file as the deployment says to, and resolves with its id', async () => {
    const onSuccess = vi.fn()
    const { upload, isUploading, progress, storageId, error } = await inSetup(() => useUpload({ onSuccess }))
    const sent = upload(file('a'))
    await flushPromises()
    const [request] = FakeUpload.all
    expect(request).toMatchObject({ method: 'POST', url: 'https://files.test/put', headers: { 'X-Kind': 'a' } })
    expect(isUploading.value).toBe(true)
    request!.upload.onprogress!({ lengthComputable: true, loaded: 1, total: 4 })
    expect(progress.value).toBe(0.25)
    await request!.answer()
    expect(await sent).toBe('kept-sent-1')
    expect(backend.callsTo('backend:finishUpload')).toEqual([{ uploadId: 'upload-1', storageId: 'sent-1' }])
    expect(onSuccess).toHaveBeenCalledWith('kept-sent-1', expect.any(File))
    expect([isUploading.value, progress.value, storageId.value, error.value]).toEqual([false, 1, 'kept-sent-1', null])
  })

  it('sends a large file to the bucket with a PUT, which names no file', async () => {
    backend.stub('backend:startUpload', () => ({ uploadId: 'large', url: 'https://bucket.test/uploads/large', method: 'PUT', headers: { 'if-none-match': '*' } }))
    backend.stub('backend:finishUpload', () => 'kept-large')
    const { upload } = await inSetup(() => useUpload())
    const sent = upload(file('a'))
    await flushPromises()
    const [request] = FakeUpload.all
    expect(request).toMatchObject({ method: 'PUT', url: 'https://bucket.test/uploads/large', headers: { 'if-none-match': '*' } })
    request!.status = 200
    request!.onload!()
    expect(await sent).toBe('kept-large')
    expect(backend.callsTo('backend:finishUpload')).toEqual([{ uploadId: 'large' }])
  })

  it('answers null with the refusal, the failure, or nothing for a canceled one', async () => {
    const onError = vi.fn()
    const { upload, cancel, error } = await inSetup(() => useUpload({ onError }))
    backend.stub('backend:startUpload', () => {
      throw backendError('invalid_input', { field: 'file', reason: 'too_large' })
    })
    expect(await upload(file('a'))).toBeNull()
    expect(error.value).toMatchObject({ code: 'invalid_input', data: { reason: 'too_large' } })
    expect(FakeUpload.all).toEqual([])

    backend.stub('backend:startUpload', () => ({ uploadId: 'u', url: 'https://files.test/put', method: 'POST', headers: {} }))
    const failing = upload(file('a'))
    await flushPromises()
    await FakeUpload.all[0]!.answer(500)
    expect(await failing).toBeNull()
    expect(error.value?.code).toBe('unavailable')
    expect(onError).toHaveBeenCalledTimes(2)

    const canceled = upload(file('a'))
    await flushPromises()
    cancel()
    expect(await canceled).toBeNull()
    expect(error.value).toBeNull()
    expect(onError).toHaveBeenCalledTimes(2)
  })
})

describe('useUploadQueue', () => {
  it('sends a few files at a time, each through prepare and after with its own data', async () => {
    const after = vi.fn(async () => null)
    const onComplete = vi.fn()
    const queue = await inSetup(() => useUploadQueue<number>({
      concurrency: 2,
      prepare: async original => new Blob([await original.text(), '!']),
      after: (id, item) => after(...[id, item.data] as unknown as []),
      onComplete,
    }))
    queue.enqueue([file('a'), file('b')], 1)
    queue.enqueue(file('c'), 2)
    await flushPromises()
    expect([queue.activeCount.value, queue.pendingCount.value, queue.isUploading.value]).toEqual([2, 1, true])
    expect(await (FakeUpload.all[0]!.body as Blob).text()).toBe('a!')
    await FakeUpload.all[0]!.answer()
    expect(FakeUpload.all).toHaveLength(3)
    await FakeUpload.all[1]!.answer()
    expect(onComplete).not.toHaveBeenCalled()
    await FakeUpload.all[2]!.answer()
    expect(after.mock.calls).toEqual([['kept-sent-1', 1], ['kept-sent-2', 1], ['kept-sent-3', 2]])
    expect(onComplete).toHaveBeenCalledTimes(1)
    expect(queue.items.value.map(item => item.status)).toEqual(['success', 'success', 'success'])
    expect([queue.progress.value, queue.isUploading.value]).toEqual([1, false])
  })

  it('retries a failure from the step it stopped at, and sends a refused file again', async () => {
    const outcomes: unknown[] = [new Error('fetch failed'), backendError('invalid_input', { field: 'file', reason: 'unsupported_type' }), null]
    const after = async () => {
      const outcome = outcomes.shift()
      if (outcome) throw outcome
    }
    const onItemError = vi.fn()
    const { items, enqueue, retry } = await inSetup(() => useUploadQueue({ after, onItemError }))
    enqueue(file('a'))
    await flushPromises()
    await FakeUpload.all[0]!.answer()
    expect(items.value[0]).toMatchObject({ status: 'error', refused: false, storageId: 'kept-sent-1' })
    retry()
    await flushPromises()
    // The claim alone ran again, and turned the file away.
    expect(FakeUpload.all).toHaveLength(1)
    expect(items.value[0]).toMatchObject({ status: 'error', refused: true, error: { code: 'invalid_input' } })
    retry(items.value[0]!.id)
    await flushPromises()
    expect(FakeUpload.all).toHaveLength(2)
    await FakeUpload.all[1]!.answer()
    expect(items.value[0]).toMatchObject({ status: 'success', refused: false, error: null, storageId: 'kept-sent-2' })
    expect(onItemError).toHaveBeenCalledTimes(2)
  })

  it('cancel holds the queue until retry, and leaves a file in its last step to finish', async () => {
    let finish = () => {}
    const after = vi.fn(() => new Promise<void>((resolve) => {
      finish = resolve
    }))
    const { items, enqueue, cancel, retry, isUploading } = await inSetup(() => useUploadQueue({ concurrency: 2, after }))
    enqueue([file('a'), file('b'), file('c')])
    await flushPromises()
    await FakeUpload.all[0]!.answer()
    expect(items.value.map(item => item.stage)).toEqual(['after', 'upload', null])
    cancel()
    await flushPromises()
    expect(items.value.map(item => item.status)).toEqual(['uploading', 'pending', 'pending'])
    finish()
    await flushPromises()
    expect(items.value.map(item => item.status)).toEqual(['success', 'pending', 'pending'])
    expect([isUploading.value, FakeUpload.all.length]).toEqual([false, 2])
    retry()
    await flushPromises()
    expect(FakeUpload.all).toHaveLength(4)
  })

  it('remove and clear stop what runs, and say nothing of it', async () => {
    const said = vi.fn()
    const { items, enqueue, remove, clear } = await inSetup(() => useUploadQueue({ concurrency: 1, onItemError: said, onItemSuccess: said, onComplete: said }))
    enqueue([file('a'), file('b')])
    await flushPromises()
    remove(items.value[0]!.id)
    await flushPromises()
    expect(items.value).toHaveLength(1)
    expect(FakeUpload.all).toHaveLength(2)
    clear()
    await flushPromises()
    expect(items.value).toEqual([])
    expect(said).not.toHaveBeenCalled()
  })
})
