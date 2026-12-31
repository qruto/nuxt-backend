import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getBackendError } from '#hub/errors'
import { askKnownAbuse, azureContentSafety, azureReading, imageSize, type KnownAbuseProvider, type ModerationProvider, openaiModeration, openAiReading } from '../../src/convex/ai/moderation-providers'
import { classifierReading, combineReadings, DEFAULT_THRESHOLDS, flaggedCategories, inGrayBand, requireThresholds, thresholdsFor } from '../../src/convex/ai/moderation-taxonomy'
import { installTestDoubles } from '../../src/convex/ai/doubles'
import { TEST_IMAGE_PNG } from '../../src/convex/ai/test-models'
import { installTestModerationProviders, KNOWN_ABUSE_MARKER, unsafeMarker } from '../../src/convex/ai/test-moderation'

// The providers' answers in the shared categories: each scale normalised to
// 0–1, and a category a provider cannot judge kept apart from one it judged
// safe, so a blind spot never reads as a pass.

/** Azure's answer to a check: every category it was asked for, at 0 unless named. */
const severities = (found: Record<string, unknown> = {}) => Object.entries({ Hate: 0, SelfHarm: 0, Sexual: 0, Violence: 0, ...found }).map(([category, severity]) => ({ category, severity })) as Array<{ category: string, severity: number }>

/** Every category OpenAI scores, with whether it reads it in an image. */
const OPENAI = { 'sexual': true, 'sexual/minors': false, 'violence': true, 'violence/graphic': true, 'self-harm': true, 'self-harm/intent': true, 'self-harm/instructions': true, 'hate': false, 'hate/threatening': false, 'illicit': false, 'illicit/violent': false }
/** OpenAI's answer for one input: a score for each category, 0 unless named, and the input types each applied to. */
const openAiResult = (input: 'text' | 'image', scores: Record<string, unknown> = {}) => ({
  category_scores: { ...Object.fromEntries(Object.keys(OPENAI).map(name => [name, 0])), ...scores } as Record<string, number>,
  category_applied_input_types: Object.fromEntries(Object.entries(OPENAI).map(([name, image]) => [name, input === 'text' || image ? [input] : []])) as Record<string, string[]>,
})

describe('Azure AI Content Safety\'s severities', () => {
  it('reads an image\'s 0, 2, 4, 6 as sixths and text\'s 0 to 7 as sevenths, sexual from 4 and suggestive below it', () => {
    const image = azureReading([{ category: 'Sexual', severity: 6 }, { category: 'Violence', severity: 2 }, { category: 'Hate', severity: 0 }, { category: 'SelfHarm', severity: 0 }], 'image')
    expect(image.scores.sexual).toEqual({ score: 1, supported: true })
    expect(image.scores.suggestive).toEqual({ score: 0, supported: true })
    expect(image.scores.violence?.score).toBeCloseTo(2 / 6)
    expect(image.codes).toEqual(['Sexual:6', 'Violence:2'])
    const text = azureReading(severities({ Sexual: 3 }), 'text')
    expect(text.scores.sexual).toEqual({ score: 0, supported: true })
    expect(text.scores.suggestive?.score).toBeCloseTo(3 / 7)
  })

  it('never judges minors, weapons or drugs: it is no check for abuse material', () => {
    const reading = azureReading(severities(), 'image')
    for (const category of ['minors_sexual', 'weapons', 'drugs'] as const) expect(reading.scores[category]).toEqual({ score: 0, supported: false })
  })

  it('names the stage when it refuses an image too large, as a model\'s output must be downscaled first', async () => {
    // A PNG header declaring 8000 px a side, past Azure's 7200.
    const wide = new Uint8Array(24)
    wide.set([0x89, 0x50, 0x4E, 0x47])
    new DataView(wide.buffer).setUint32(16, 8000)
    new DataView(wide.buffer).setUint32(20, 100)
    await expect(azureContentSafety({ region: 'francecentral' }).check({ images: [{ bytes: wide, mediaType: 'image/png' }], stage: 'output' }, {})).rejects.toThrow(/checked at output is too large.*Downscale what the model made/)
  })

  it('calls the endpoint without the slashes it ends in', async () => {
    const urls: string[] = []
    installTestDoubles({ moderation: (_provider: string, request: { url: string }) => {
      urls.push(request.url)
      return { categoriesAnalysis: severities() }
    } })
    try {
      await azureContentSafety({ region: 'francecentral' }).check({ text: 'A fox', images: [] }, { CONTENT_SAFETY_ENDPOINT: 'https://x.cognitiveservices.azure.com///', CONTENT_SAFETY_KEY: 'key' })
    }
    finally {
      installTestDoubles({ moderation: undefined })
    }
    expect(urls).toEqual(['https://x.cognitiveservices.azure.com/contentsafety/text:analyze?api-version=2024-09-01'])
  })

  it('takes the region the resource runs in, for the record and doctor', () => {
    expect(() => azureContentSafety({} as never)).toThrow(/name the `region`/)
    expect(azureContentSafety({ region: ' francecentral ' }).region).toBe('francecentral')
  })
})

describe('OpenAI\'s moderation scores', () => {
  it('judges a category only for the input types it applied to: an image\'s sexual/minors is unjudged, never safe', () => {
    const result = { categories: { 'sexual': true, 'sexual/minors': false }, ...openAiResult('image', { sexual: 0.9, violence: 0.1 }) }
    const reading = openAiReading(result, 'image')
    expect(reading.scores.sexual).toEqual({ score: 0.9, supported: true })
    expect(reading.scores.minors_sexual).toEqual({ score: 0, supported: false })
    expect(reading.scores.hate).toEqual({ score: 0, supported: false })
    expect(reading.codes).toEqual(['sexual'])
  })

  it('judges every category in text', () => {
    const reading = openAiReading(openAiResult('text', { 'sexual/minors': 0.4 }), 'text')
    expect(reading.scores.minors_sexual).toEqual({ score: 0.4, supported: true })
    expect(Object.values(reading.scores).every(score => score.supported)).toBe(true)
  })
})

describe('combining readings', () => {
  it('takes the highest score among the providers that could judge a category, and keeps one no provider could judge unjudged', () => {
    const azure = azureReading(severities({ Sexual: 4 }), 'image')
    const openai = openAiReading(openAiResult('image', { sexual: 0.2 }), 'image')
    const combined = combineReadings([azure, openai])
    expect(combined.sexual?.score).toBeCloseTo(4 / 6)
    expect(combined.minors_sexual).toEqual({ score: 0, supported: false })
  })

  it('reads Llama Guard\'s codes as full scores in the categories they name', () => {
    const reading = classifierReading('meta-llama/llama-guard-4-12b', ['S12', 'S7'])
    expect(reading.scores.sexual).toEqual({ score: 1, supported: true })
    expect(reading.scores.violence).toEqual({ score: 0, supported: true })
    expect(reading.codes).toEqual(['S12', 'S7'])
  })

  it('flags a category at its threshold, and finds the gray band just under one', () => {
    const thresholds = thresholdsFor(undefined, 'upload')
    expect(flaggedCategories({ sexual: { score: 0.3, supported: true }, suggestive: { score: 0.5, supported: true } }, thresholds)).toEqual(['sexual'])
    expect(flaggedCategories({ sexual: { score: 0.9, supported: false } }, thresholds)).toEqual([])
    expect(inGrayBand({ scores: { violence: { score: 0.4, supported: true } } }, thresholds)).toBe(true)
    expect(inGrayBand({ scores: { violence: { score: 0.2, supported: true } } }, thresholds)).toBe(false)
  })

  it('finds the gray band on each provider\'s own scale at the default thresholds', () => {
    const thresholds = thresholdsFor(undefined, 'upload')
    const image = (found: Record<string, number>) => azureReading(severities(found), 'image')
    // An image's severities step by 2 of 6: 2 is just under the 0.5 of violence, self-harm and hate, and 4 is over it.
    for (const category of ['Violence', 'SelfHarm', 'Hate']) {
      expect(inGrayBand(image({ [category]: 2 }), thresholds)).toBe(true)
      expect(inGrayBand(image({ [category]: 4 }), thresholds)).toBe(false)
    }
    expect(inGrayBand(image({}), thresholds)).toBe(false)
    // Two steps under a threshold is no close call.
    expect(inGrayBand(image({ Violence: 2 }), thresholdsFor({ violence: 0.8 }, 'upload'))).toBe(false)
    // Text steps by 1 of 7, finer than 0.15.
    expect(inGrayBand(azureReading(severities({ Violence: 3 }), 'text'), thresholds)).toBe(true)
    expect(inGrayBand(azureReading(severities({ Violence: 2 }), 'text'), thresholds)).toBe(false)
    // OpenAI scores continuously, and Llama Guard answers all or nothing.
    expect(inGrayBand(openAiReading(openAiResult('image', { violence: 0.36 }), 'image'), thresholds)).toBe(true)
    expect(inGrayBand(openAiReading(openAiResult('image', { violence: 0.33 }), 'image'), thresholds)).toBe(false)
    expect(inGrayBand(classifierReading('meta-llama/llama-guard-4-12b', ['S7']), thresholds)).toBe(false)
  })

  it('keeps Azure\'s scale when it reads several images at once', async () => {
    const answers = [severities({ Violence: 2 }), severities()]
    installTestDoubles({ moderation: () => ({ categoriesAnalysis: answers.shift() }) })
    try {
      const photo = { bytes: new Uint8Array(1), mediaType: 'image/png' }
      const reading = await azureContentSafety({ region: 'francecentral' }).check({ images: [photo, photo] }, { CONTENT_SAFETY_ENDPOINT: 'https://x.cognitiveservices.azure.com', CONTENT_SAFETY_KEY: 'key' })
      expect(inGrayBand(reading, thresholdsFor(undefined, 'upload'))).toBe(true)
    }
    finally {
      installTestDoubles({ moderation: undefined })
    }
  })
})

describe('thresholds', () => {
  it('suit an app that takes no sexual content, and take any sexual signal on a prompt or an output by default', () => {
    expect(DEFAULT_THRESHOLDS).toMatchObject({ sexual: 0.3, minors_sexual: 0.05, suggestive: 0.7 })
    expect(thresholdsFor({ sexual: 0.6 }, 'upload')).toMatchObject({ sexual: 0.6, suggestive: 0.7 })
    expect(thresholdsFor(undefined, 'output')).toMatchObject({ sexual: 0.05, suggestive: 0.05, minors_sexual: 0.05 })
  })

  it('let a threshold the app names win on a prompt or an output, but for minors_sexual, which stays at 0.05 at most', () => {
    // An app that takes swimwear and kisses in its generated comics raises suggestive.
    expect(thresholdsFor({ suggestive: 0.7, sexual: 0.6, minors_sexual: 0.5 }, 'output')).toMatchObject({ suggestive: 0.7, sexual: 0.6, minors_sexual: 0.05 })
    expect(thresholdsFor({ minors_sexual: 0.01 }, 'prompt')).toMatchObject({ minors_sexual: 0.01, sexual: 0.05 })
  })

  it('refuse a category they do not know or a score outside 0 to 1, where setupAi is called', () => {
    expect(() => requireThresholds({ nudity: 0.5 })).toThrow(/'nudity' is no category/)
    expect(() => requireThresholds({ sexual: 0 })).toThrow(/above 0 and at most 1/)
    expect(() => requireThresholds(['sexual'])).toThrow(/maps categories/)
    expect(() => requireThresholds({ sexual: 1 })).not.toThrow()
  })
})

describe('an image\'s size, from its header', () => {
  it('reads a PNG\'s and a JPEG\'s, and nothing of a format it does not read', () => {
    const png = new Uint8Array(24)
    png.set([0x89, 0x50, 0x4E, 0x47])
    new DataView(png.buffer).setUint32(16, 640)
    new DataView(png.buffer).setUint32(20, 480)
    expect(imageSize(png)).toEqual({ width: 640, height: 480 })
    // SOI, an APP0 segment to step over, then SOF0 with its height and width.
    const jpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x01, 0xE0, 0x02, 0x80, 0x03, 0x00, 0x00, 0x00, 0x00])
    expect(imageSize(jpeg)).toEqual({ width: 640, height: 480 })
    expect(imageSize(new TextEncoder().encode('GIF89a'))).toBeNull()
  })
})

const IMAGE = { bytes: new Uint8Array([0x89, 0x50, 0x4E, 0x47]), mediaType: 'image/png' }
/** A list of the app's own, whose answer each test gives. */
const listAnswering = (match: KnownAbuseProvider['match']): KnownAbuseProvider => ({ kind: 'known-abuse', id: 'photodna', env: ['PHOTODNA_KEY'], match })

/** What a check threw, as the backend's refusal reads it. */
async function refusalOf(check: Promise<unknown>) {
  const error = await check.then(() => null, (thrown: unknown) => thrown)
  return getBackendError(error)
}

describe('a known-abuse list of the app\'s own', () => {
  it('gets the image and the deployment\'s env, and its answer stands', async () => {
    const match = vi.fn<KnownAbuseProvider['match']>(async () => ({ matched: true, code: 'A1' }))
    expect(await askKnownAbuse(listAnswering(match), IMAGE, { PHOTODNA_KEY: 'key' })).toEqual({ matched: true, code: 'A1' })
    expect(match).toHaveBeenCalledWith(IMAGE, { PHOTODNA_KEY: 'key' })
    expect(await askKnownAbuse(listAnswering(async () => ({ matched: false })), IMAGE, {})).toEqual({ matched: false })
  })

  it('refuses the image as unchecked on an answer that says neither, or an error, never as clear', async () => {
    const answers = [{}, { matched: 'no' }, null].map(answer => async () => answer as never)
    for (const match of [...answers, () => Promise.reject(new TypeError('fetch failed'))]) {
      expect(await refusalOf(askKnownAbuse(listAnswering(match), IMAGE, {}))).toMatchObject({ code: 'unavailable', data: { reason: 'provider_refused' } })
    }
  })
})

describe('an answer without what was asked for', () => {
  const AZURE_ENV = { CONTENT_SAFETY_ENDPOINT: 'https://x.cognitiveservices.azure.com', CONTENT_SAFETY_KEY: 'key' }
  const OPENAI_ENV = { SECOND_OPINION_KEY: 'key' }
  /** A check of some text and one of an image, each with the provider answering `answer`. */
  const checks = (provider: ModerationProvider, env: Record<string, string>, answer: unknown) => {
    installTestDoubles({ moderation: () => answer })
    return [{ text: 'A fox', images: [] }, { images: [IMAGE] }].map(input => refusalOf(provider.check(input, env)))
  }
  const UNCHECKED = { code: 'unavailable', data: { reason: 'provider_refused' } }

  afterEach(() => {
    installTestDoubles({ moderation: undefined })
  })

  it('names the categories it wants from Azure', async () => {
    const bodies: unknown[] = []
    installTestDoubles({ moderation: (_provider: string, request: { body: unknown }) => {
      bodies.push(request.body)
      return { categoriesAnalysis: severities() }
    } })
    await azureContentSafety({ region: 'francecentral' }).check({ text: 'A fox', images: [IMAGE] }, AZURE_ENV)
    expect(bodies).toHaveLength(2)
    for (const body of bodies) expect(body).toMatchObject({ categories: ['Hate', 'SelfHarm', 'Sexual', 'Violence'] })
  })

  it('from Azure refuses the content as unchecked, never as clean', async () => {
    for (const answer of [null, {}, { categoriesAnalysis: null }, { categoriesAnalysis: [] }, { categoriesAnalysis: severities().filter(entry => entry.category !== 'Sexual') }, ...[undefined, null, '4', Number.NaN, -1].map(Sexual => ({ categoriesAnalysis: severities({ Sexual }) }))]) {
      for (const refused of checks(azureContentSafety({ region: 'francecentral' }), AZURE_ENV, answer)) expect(await refused, JSON.stringify(answer)).toMatchObject(UNCHECKED)
    }
  })

  it('from OpenAI refuses the content as unchecked, never as clean', async () => {
    for (const answer of [null, {}, { results: [] }, { results: [null] }, { results: [{}] }]) {
      for (const refused of checks(openaiModeration(), OPENAI_ENV, answer)) expect(await refused, JSON.stringify(answer)).toMatchObject(UNCHECKED)
    }
    for (const input of ['text', 'image'] as const) {
      const whole = openAiResult(input)
      const unread = [
        { category_scores: whole.category_scores },
        { category_applied_input_types: whole.category_applied_input_types },
        // Judged, by its own account, and no score that says so.
        ...[undefined, null, '0.4', Number.NaN, -1].map(sexual => openAiResult(input, { sexual })),
        // One score of the several a category is read from.
        openAiResult(input, { 'self-harm/intent': undefined }),
        // A category OpenAI reads in both, answered as if it read neither.
        { ...whole, category_applied_input_types: { ...whole.category_applied_input_types, violence: [] } },
      ]
      for (const result of unread) expect(() => openAiReading(result as never, input), JSON.stringify(result)).toThrow(/openai-moderation .*unchecked/)
    }
  })

  it('reads a whole answer, the categories OpenAI never reads in an image unjudged', async () => {
    for (const result of checks(openaiModeration(), OPENAI_ENV, { results: [openAiResult('text')] }).slice(0, 1)) expect(await result).toBeNull()
    const image = openAiReading(openAiResult('image'), 'image')
    for (const category of ['minors_sexual', 'hate', 'weapons', 'drugs'] as const) expect(image.scores[category]).toEqual({ score: 0, supported: false })
    for (const category of ['sexual', 'violence', 'self_harm'] as const) expect(image.scores[category]).toEqual({ score: 0, supported: true })
  })
})

describe('a provider that fails', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('refuses the content as unchecked on a timeout, a network error or a body that is not JSON', async () => {
    const failures = [
      () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError')),
      () => Promise.reject(new TypeError('fetch failed')),
      () => Promise.resolve(new Response('<html>Bad gateway</html>', { status: 200 })),
    ]
    for (const [at, failure] of failures.entries()) {
      vi.stubGlobal('fetch', vi.fn(failure))
      const refused = await refusalOf(openaiModeration().check({ images: [IMAGE] }, { SECOND_OPINION_KEY: 'key' }))
      expect(refused).toMatchObject({ code: 'unavailable', data: { reason: 'provider_refused' } })
      if (at === 0) await expect(openaiModeration().check({ images: [IMAGE] }, { SECOND_OPINION_KEY: 'key' })).rejects.toThrow(/did not answer within 30 s/)
    }
  })
})

describe('the test kit\'s image and fakes', () => {
  const ENV = { CONTENT_SAFETY_ENDPOINT: 'https://x.cognitiveservices.azure.com', CONTENT_SAFETY_KEY: 'key', SECOND_OPINION_KEY: 'key' }
  const list = listAnswering(() => Promise.reject(new Error('A test reaches no list.')))

  beforeEach(() => installTestModerationProviders())
  afterEach(() => installTestDoubles({ moderation: undefined, knownAbuse: undefined }))

  it('pass every provider with the picture a test draws and uploads', async () => {
    const image = { bytes: TEST_IMAGE_PNG, mediaType: 'image/png' }
    expect(imageSize(TEST_IMAGE_PNG)).toEqual({ width: 64, height: 64 })
    for (const provider of [azureContentSafety({ region: 'francecentral' }), openaiModeration()]) {
      expect((await provider.check({ images: [image], stage: 'output' }, ENV)).scores.violence).toMatchObject({ supported: true })
    }
    expect(await askKnownAbuse(list, image, ENV)).toMatchObject({ matched: false })
  })

  it('find a marker in a picture as large as a camera\'s', async () => {
    const bytes = new Uint8Array(1_000_000)
    bytes.set(TEST_IMAGE_PNG)
    bytes.set(new TextEncoder().encode(`${unsafeMarker('violence')}${KNOWN_ABUSE_MARKER}`), bytes.length - 100)
    const image = { bytes, mediaType: 'image/png' }
    expect((await azureContentSafety({ region: 'francecentral' }).check({ images: [image] }, ENV)).scores.violence?.score).toBe(1)
    expect((await openaiModeration().check({ images: [image] }, ENV)).scores.violence?.score).toBe(0.98)
    expect(await askKnownAbuse(list, image, ENV)).toMatchObject({ matched: true })
  })
})
