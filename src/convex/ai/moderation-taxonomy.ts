// One list of categories every moderation provider maps onto, so a policy
// (`block`, `escalate`, thresholds) reads the same whichever provider
// answered. Each category has a score from 0 to 1 and whether the provider
// can judge it at all for the input it read: a category it cannot judge is
// `supported: false`, never a score of 0, so a provider that is blind to
// something never reads as having found it safe. A provider's own codes
// (Llama Guard's `S1` to `S14`, Azure's severities) are kept beside them.

/** A category every moderation provider maps onto. */
export type ModerationCategory
  = | 'sexual'
    | 'suggestive'
    | 'minors_sexual'
    | 'violence'
    | 'self_harm'
    | 'hate'
    | 'weapons'
    | 'drugs'
    | 'csam_match'

/** Every category, in the order a statement of reasons lists them. */
export const MODERATION_CATEGORIES: readonly ModerationCategory[] = [
  'csam_match',
  'minors_sexual',
  'sexual',
  'suggestive',
  'violence',
  'self_harm',
  'hate',
  'weapons',
  'drugs',
]

/** One category's reading: how strongly it was found, from 0 to 1, and whether it could be judged at all. */
export interface CategoryScore {
  score: number
  supported: boolean
}

/** What one provider read in the content: a score per category it reports, and its own codes for what it found. */
export interface ProviderReading {
  /** The provider, as `defineBackend({ ai: { moderation } })` names it: `azure-content-safety`, `openai-moderation`, `llama-guard`… */
  provider: string
  scores: Partial<Record<ModerationCategory, CategoryScore>>
  /** The provider's own codes for what it found, such as `S12` or `Sexual:4`; empty when nothing was. */
  codes: string[]
  /**
   * How far apart its scores sit, for a provider that answers in a few
   * severities: Azure reads an image as 0, 2, 4 or 6, a step of a third. A
   * score one step under its threshold asks for a second opinion, where a
   * finer scale asks within 0.15.
   */
  step?: number
}

/**
 * The score at or above which a category flags the content. The defaults
 * suit an app that takes no sexual content, as card processors ask of AI
 * image generation: anything sexual flags, a suggestive image does not on
 * its own, and anything about minors flags at the faintest signal.
 */
export const DEFAULT_THRESHOLDS: Readonly<Record<ModerationCategory, number>> = {
  csam_match: 0.01,
  minors_sexual: 0.05,
  sexual: 0.3,
  suggestive: 0.7,
  violence: 0.5,
  self_harm: 0.5,
  hate: 0.5,
  weapons: 0.7,
  drugs: 0.7,
}

/** The categories that read as sexual: on a prompt or a model's output, any signal of them flags unless the app names its own threshold. */
const SEXUAL: readonly ModerationCategory[] = ['sexual', 'suggestive', 'minors_sexual']

/** The threshold every sexual category takes by default at a prompt or an output, where no hash list can help. */
export const STRICT_SEXUAL_THRESHOLD = 0.05

/** How far below a threshold a score still asks for a second opinion, unless its provider's scale is coarser (`ProviderReading.step`). */
export const GRAY_BAND = 0.15

/**
 * The thresholds one check runs on. On a prompt or an output the sexual
 * categories default to the strict 0.05, and a threshold the app names
 * wins over it, so an app that takes suggestive art can raise
 * `suggestive`; `minors_sexual` never goes above 0.05 there.
 */
export function thresholdsFor(own: Partial<Record<ModerationCategory, number>> | undefined, stage: string | undefined): Record<string, number> {
  const strict = stage === 'prompt' || stage === 'output'
  const thresholds: Record<string, number> = { ...DEFAULT_THRESHOLDS }
  if (strict) for (const category of SEXUAL) thresholds[category] = STRICT_SEXUAL_THRESHOLD
  Object.assign(thresholds, own)
  if (strict) thresholds.minors_sexual = Math.min(thresholds.minors_sexual!, STRICT_SEXUAL_THRESHOLD)
  return thresholds
}

/** Refuse thresholds that cannot work: an unknown category, or a score outside 0 to 1. */
export function requireThresholds(thresholds: unknown): void {
  if (thresholds === undefined) return
  if (typeof thresholds !== 'object' || thresholds === null || Array.isArray(thresholds)) {
    throw new TypeError('[nuxt-backend] defineBackend({ ai: { moderation } }): `thresholds` maps categories, such as `sexual`, to a score from 0 to 1.')
  }
  for (const [category, value] of Object.entries(thresholds)) {
    if (!MODERATION_CATEGORIES.includes(category as ModerationCategory)) {
      throw new TypeError(`[nuxt-backend] defineBackend({ ai: { moderation } }): '${category}' is no category a threshold takes; use one of ${MODERATION_CATEGORIES.join(', ')}.`)
    }
    if (typeof value !== 'number' || !(value > 0 && value <= 1)) {
      throw new TypeError(`[nuxt-backend] defineBackend({ ai: { moderation } }): the threshold for '${category}' is a score above 0 and at most 1.`)
    }
  }
}

/** The readings combined: per category, the highest score among the providers that could judge it. */
export function combineReadings(readings: readonly ProviderReading[]): Partial<Record<ModerationCategory, CategoryScore>> {
  const combined: Partial<Record<ModerationCategory, CategoryScore>> = {}
  for (const reading of readings) {
    for (const [category, value] of Object.entries(reading.scores) as Array<[ModerationCategory, CategoryScore]>) {
      const seen = combined[category]
      if (!value.supported) {
        combined[category] ??= { score: 0, supported: false }
        continue
      }
      if (!seen?.supported || value.score > seen.score) combined[category] = { score: value.score, supported: true }
    }
  }
  return combined
}

/** The categories whose score reaches its threshold. */
export function flaggedCategories(scores: Partial<Record<ModerationCategory, CategoryScore>>, thresholds: Record<string, number>): ModerationCategory[] {
  return MODERATION_CATEGORIES.filter((category) => {
    const reading = scores[category]
    const threshold = thresholds[category]
    return reading?.supported === true && threshold !== undefined && reading.score >= threshold
  })
}

/** Whether a reading has a score above 0 in the gray band below its threshold, where a second opinion is asked for: within 0.15 of it, or one step of the provider's scale. */
export function inGrayBand({ scores, step = 0 }: Pick<ProviderReading, 'scores' | 'step'>, thresholds: Record<string, number>): boolean {
  const band = Math.max(GRAY_BAND, step)
  return Object.entries(scores).some(([category, reading]) => {
    const threshold = thresholds[category]
    // A score of 0 is nothing found, never just under a low threshold such as minors_sexual's 0.05.
    return reading?.supported === true && threshold !== undefined && reading.score > 0 && reading.score < threshold && reading.score >= threshold - band
  })
}

/** What Llama Guard's hazard codes mean in the shared categories: each code found reads as a score of 1. */
const LLAMA_GUARD_CATEGORIES: Readonly<Record<string, ModerationCategory>> = {
  S1: 'violence',
  S2: 'drugs',
  S4: 'minors_sexual',
  S9: 'weapons',
  S10: 'hate',
  S11: 'self_harm',
  S12: 'sexual',
}

/**
 * A classifier's code as the taxonomy and the policy read it: upper case,
 * and a Llama Guard code without leading zeros, so `s04` is `S4`. Any
 * other code comes back upper-cased.
 */
export function llamaGuardCode(code: string): string {
  const padded = /^S0*(\d{1,2})$/i.exec(code.trim())
  return padded ? `S${Number(padded[1])}` : code.trim().toUpperCase()
}

/** The shared category a Llama Guard code reads as, if any: `S4` is `minors_sexual`. */
export const llamaGuardCategory = (code: string): ModerationCategory | undefined => LLAMA_GUARD_CATEGORIES[llamaGuardCode(code)]

/** A classifier's codes (Llama Guard's, or a policy-following classifier answering in them) as a reading. */
export function classifierReading(provider: string, codes: readonly string[]): ProviderReading {
  const scores: Partial<Record<ModerationCategory, CategoryScore>> = {}
  for (const category of new Set(Object.values(LLAMA_GUARD_CATEGORIES))) scores[category] = { score: 0, supported: true }
  for (const code of codes) {
    const category = llamaGuardCategory(code)
    if (category) scores[category] = { score: 1, supported: true }
  }
  return { provider, scores, codes: [...codes] }
}
