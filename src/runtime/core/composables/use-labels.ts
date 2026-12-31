import { computed, toValue, type ComputedRef, type MaybeRefOrGetter, type VNodeChild } from 'vue'
import { tryUseNuxtApp } from '#imports'
import { findLabel, formatLabel, type LabelParams, type LabelTree } from '../../../convex/labels/format.js'
import type { BackendLabels, LabelGroup, LabelGroupOverrides, LabelKey } from '../../../convex/labels/index.js'
import { translateBackendError } from '../../../convex/core/errors.js'
import { intlLocaleOf } from '../utils/active-locale'
import { type BackendError, failureOf, isUnexpected, isUnworded } from '../utils/backend-error'
import { logOriginal } from '../utils/diagnostics'
import { formatNumber } from '../utils/format'
import { englishLabels } from '../utils/label-registry'
import { useBackendConfig } from './use-backend-config'

export type { BackendLabels, LabelGroup, LabelGroupOverrides, LabelKey, LabelOverrides, LabelParams } from '../../../convex/labels/index.js'

/** What a rich label fills in: text, or a node of its own (a link, a `<strong>`). */
export type RichLabelParams = Record<string, string | number | VNodeChild>

/** What `useLabels(group)` returns. */
export interface UseLabelsReturn<G extends LabelGroup> {
  /**
   * The label at `key` in the group, filled in: `{name}` takes `params.name`,
   * and `params.count` picks the plural form. The first source that has the
   * key wins: the component's `labels` prop, `appConfig.backend.labels`, the
   * `backend.<group>.<key>` message of `@nuxtjs/i18n`, then English. Reactive:
   * read it in a render function or a `computed`, and it follows a locale
   * switch.
   */
  t: (key: LabelKey<BackendLabels[G]>, params?: LabelParams) => string
  /**
   * The same label as a list of children, with a node where a param is one:
   * `rich('invited', { inviter: h('strong', email) })`. A translation moves
   * the node where its language puts the placeholder.
   */
  rich: (key: LabelKey<BackendLabels[G]>, params?: RichLabelParams) => VNodeChild[]
  /**
   * The sentence to show for a failure, in the active language: a
   * composable's `error`, or anything a call threw, read the way a
   * composable reads it. A catalog refusal reads through the `errors` group;
   * a sentence written for the person stays as written; a failure without a
   * code reads as `fallback` when one is given (a component's own sentence
   * for the action that failed), else as `errors.unavailable_unexpected`.
   */
  errorMessage: (error: unknown, fallback?: string) => string
  /**
   * The label at `group.key` of any group, or `null` when no source has it
   * (not the component's `labels` when the key is of its own group, not `appConfig.backend.labels`, not a
   * `backend.<group>.<key>` message, not the package's English): for a key
   * your own data names, such as a task's `label`, which is plain text when
   * it is not a key.
   */
  lookup: (key: string, params?: LabelParams) => string | null
  /** The active `@nuxtjs/i18n` locale, or `undefined` without it: for `Intl` dates and numbers. */
  locale: ComputedRef<string | undefined>
}

/** The part of the `@nuxtjs/i18n` global composer this reads. */
interface I18nComposer {
  te: (key: string, locale?: string) => boolean
  t: (key: string, named: Record<string, unknown>, options: { plural?: number, missingWarn: boolean, fallbackWarn: boolean }) => string
  locale: { value: string } | string
  /** The active locale's entry in `i18n.locales`, with its BCP 47 `language` when it names one. */
  localeProperties?: { value?: { language?: string } }
}

/**
 * Where a label is looked up: every source in order (`all`), the app's
 * overrides alone (`overrides`: the component's `labels` prop where the
 * caller passes one, and app config; `errorMessage` passes none), or the
 * active locale's messages alone (`messages`: the app's, and the package's
 * in a language it translates). The last two never read the package's
 * English.
 */
type LabelSources = 'all' | 'overrides' | 'messages'

/** The `{name}` placeholders of a message. */
const placeholders = (message: string): string[] => [...new Set([...message.matchAll(/\{(\w+)\}/g)].map(([, name]) => name!))]

/** The English message at `group.key`, from the groups this page loaded. */
function englishLabel(path: string, warn = false): string | undefined {
  const [group, ...rest] = path.split('.')
  const labels = englishLabels(group!, warn)
  return labels && findLabel(labels, rest.join('.'))
}

/** Overrides already warned about, so a render loop says it once. */
const warnedOverrides = new Set<string>()

/**
 * What an override of the label at `key` (`group.key`) leaves out: the
 * placeholders its English message fills that the override does not name,
 * as an override written for an earlier wording does (`'Upgrade to'` where
 * the message is now `'Upgrade to {plan}'`). The development warning.
 *
 * @internal
 */
export function overrideWarning(key: string, message: string): string | null {
  const english = englishLabel(key)
  const missing = english === undefined ? [] : placeholders(english).filter(name => !message.includes(`{${name}}`))
  if (missing.length === 0) return null
  return `[nuxt-backend] The override of the \`${key}\` label leaves out ${missing.map(name => `{${name}}`).join(', ')}, which its English message fills: "${english}".`
}

/**
 * What an override of a kind's `title` or `body` does not reach: a
 * notification about the reader's own account (`billTo: 'user'`) reads the
 * `titleYours` or `bodyYours` at `key` first, so where the package words one
 * and the app overrode only the plain part (`override`), the packaged words
 * stay. The development warning. Only the entry tells the client which
 * billing mode it is in, so it rests on reading `key`, never on app config.
 *
 * @internal
 */
export function shadowWarning(key: string, override: string | undefined): string | null {
  if (override === undefined || !/\.(?:title|body)Yours$/.test(key) || englishLabel(key) === undefined) return null
  return `[nuxt-backend] The override of the \`${key.replace(/Yours$/, '')}\` label does not reach a notification about the reader's own account (\`billTo: 'user'\`): \`${key}\` goes first, and still reads as the package words it. Override \`${key}\` too.`
}

/**
 * Say once per key what `warning` reads, when it reads anything. Each caller
 * guards it with `import.meta.dev`, which keeps the warnings' words out of a
 * production build.
 *
 * @internal
 */
export function warnOnce(key: string, warning: () => string | null): void {
  if (warnedOverrides.has(key)) return
  const text = warning()
  if (!text) return
  warnedOverrides.add(key)
  console.warn(text)
}

// A node param travels through the formatter, and through vue-i18n's, as a
// marker no message contains; the result is split on the markers.
const OPEN = ''
const CLOSE = ''
const MARKER = new RegExp(`${OPEN}(\\w+)${CLOSE}`, 'g')

/** Whether a value already is a composable's `error` (`{ code, data, message }`), not something a call threw. */
function isFailure(error: unknown): error is { code: string, data: Record<string, unknown>, message: string } {
  return typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string'
    && typeof (error as { data?: unknown }).data === 'object' && typeof (error as { message?: unknown }).message === 'string'
}

/**
 * The labels of one packaged component's group, resolved for the person
 * reading them. Every word a packaged component or page renders is read
 * here, and an app's own can be too. A page rebuilt from the composables
 * therefore keeps the package's copy, its overrides and its translations.
 *
 * A page loads the English of the groups its code names, for the server's
 * render and the browser's alike. Write the group out,
 * `useLabels('pricing')` or `lookup('cancelFlow.reasons.price')`, and the
 * module loads that group with the code that names it. A group named only
 * through a variable shows its keys, and development says so.
 *
 * Works without `@nuxtjs/i18n`. With it, a `backend.<group>.<key>` message
 * in the active locale replaces the English default, and `locale` follows
 * it. The module registers the package's own messages for the app's English,
 * Russian, German, Spanish and French locales.
 *
 * @example
 * ```ts
 * const { t, errorMessage } = useLabels('auth')
 * t('sent', { email: 'ada@example.com' }) // 'We sent a code to ada@example.com.'
 * errorMessage(flow.error.value)          // the refusal, in the active language
 * ```
 */
export function useLabels<G extends LabelGroup>(group: G, overrides?: MaybeRefOrGetter<LabelGroupOverrides<G> | undefined>): UseLabelsReturn<G> {
  const config = useBackendConfig()
  const i18n = (tryUseNuxtApp() as { $i18n?: I18nComposer } | null)?.$i18n

  const currentLocale = () => typeof i18n?.locale === 'string' ? i18n.locale : i18n?.locale.value

  // The locale's language when `i18n.locales` names one, else its code, as a tag `Intl` takes.
  const locale = computed(() => intlLocaleOf(i18n))

  /** A number in a label, as the language writes it ("10,000 credits"), with every digit it has. */
  const written = (value: number) => formatNumber(value, { maximumFractionDigits: 20 }, locale.value)

  // An English locale holds the package's English as its own messages: registered for it, they are still the package's.
  const englishLocale = () => locale.value !== undefined && /^en(?:-|$)/i.test(locale.value)

  /**
   * A label from the app's i18n messages, `undefined` when they have none
   * of their own: asked for the active locale's alone, the package's English
   * reached through the fallback chain is not one.
   */
  const fromMessages = (path: string, params: LabelParams, english: string | undefined, sources: LabelSources): string | undefined => {
    const message = `backend.${path}`
    if (!i18n?.te(message)) return undefined
    // A placeholder without a value stays as written, as the formatter
    // leaves it; vue-i18n would leave it out.
    const named: Record<string, unknown> = Object.fromEntries(Object.entries(params).map(([name, value]) => [name, typeof value === 'number' ? written(value) : value]))
    // vue-i18n indexes a message's forms by the count, and a fraction is no index: it takes the form for many, as in the formatter.
    const fraction = typeof params.count === 'number' && !Number.isInteger(params.count)
    for (const name of english === undefined ? [] : placeholders(english)) named[name] ??= `{${name}}`
    // A key this locale leaves out falls back quietly: the package's English is the plan, not a slip.
    const text = i18n.t(message, named, { ...(typeof params.count === 'number' ? { plural: fraction ? 2 : params.count } : {}), missingWarn: false, fallbackWarn: false })
    // `te` answers through the fallback chain, so the package's own English, reached
    // from another locale or registered for an English one, is not the locale's own.
    const inLocale = i18n.te(message, currentLocale()) && !englishLocale()
    return sources === 'all' || inLocale || english === undefined || text !== formatLabel(english, params, written) ? text : undefined
  }

  /**
   * One label of any group, through the four sources in order; with
   * `sources`, through the app's overrides alone or the active locale's
   * messages alone, and the key when they have none.
   */
  const resolve = (groupName: LabelGroup, key: string, params: LabelParams, own?: LabelTree, sources: LabelSources = 'all'): string => {
    const path = `${groupName}.${key}`
    const app = (config.labels as Record<string, LabelTree | undefined>)[groupName]
    const overrideOf = (name: string) => (own ? findLabel(own, name) : undefined) ?? (app ? findLabel(app, name) : undefined)
    const override = sources === 'messages' ? undefined : overrideOf(key)
    if (override !== undefined) {
      if (import.meta.dev) warnOnce(path, () => overrideWarning(path, override))
      return formatLabel(override, params, written)
    }
    if (sources === 'overrides') return path
    if (import.meta.dev && groupName === 'notifications') warnOnce(path, () => shadowWarning(path, overrideOf(key.replace(/Yours$/, ''))))
    const english = englishLabel(path, groupName === group)
    const message = fromMessages(path, params, english, sources)
    if (message !== undefined) return message
    return english === undefined || sources !== 'all' ? path : formatLabel(english, params, written)
  }

  const t = (key: string, params: LabelParams = {}) =>
    resolve(group, key, params, toValue(overrides) as LabelTree | undefined)

  const rich = (key: string, params: RichLabelParams = {}): VNodeChild[] => {
    const nodes: Record<string, VNodeChild> = {}
    const text: LabelParams = {}
    for (const [name, value] of Object.entries(params)) {
      if (typeof value === 'string' || typeof value === 'number') text[name] = value
      else {
        nodes[name] = value
        text[name] = `${OPEN}${name}${CLOSE}`
      }
    }
    const children: VNodeChild[] = []
    let last = 0
    const filled = t(key, text)
    for (const match of filled.matchAll(MARKER)) {
      if (match.index > last) children.push(filled.slice(last, match.index))
      children.push(nodes[match[1]!])
      last = match.index + match[0].length
    }
    if (last < filled.length) children.push(filled.slice(last))
    return children
  }

  const anyGroup = (key: string, params: LabelParams = {}, sources: LabelSources = 'all', own?: LabelTree) => {
    const [groupName, ...rest] = key.split('.')
    return resolve(groupName as LabelGroup, rest.join('.'), params, groupName === group ? own : undefined, sources)
  }
  // The app's own labels first, each source from its most specific key to the code's, then the package's.
  const errorMessage = (error: unknown, fallback?: string): string => {
    const failure = (isFailure(error) ? error : failureOf(error)) as BackendError
    // The sentence says nothing of the cause, which a component that caught the error shows nowhere else.
    if (isUnexpected(failure)) logOriginal('[nuxt-backend] unexpected failure:', (failure as { cause?: unknown }).cause)
    if (fallback !== undefined && isUnworded(failure)) return fallback
    return translateBackendError(
      failure,
      anyGroup,
      (key, params) => anyGroup(key, params, 'overrides'),
      (key, params) => anyGroup(key, params, 'messages'),
    )
  }

  const lookup = (key: string, params: LabelParams = {}): string | null => {
    if (!/^[A-Z]\w*(?:\.\w+)+$/i.test(key)) return null
    const text = anyGroup(key, params, 'all', toValue(overrides) as LabelTree | undefined)
    return text === key ? null : text
  }

  return { t, rich, errorMessage, lookup, locale } as UseLabelsReturn<G>
}

/**
 * The label of a value the server names (an order's status, a role) under
 * `<group>.<subtree>.<value>`, or the value as it came when no label names
 * it: a status the provider added, a role of the app's own.
 *
 * @internal
 */
export function valueLabel<G extends LabelGroup>(labels: Pick<UseLabelsReturn<G>, 't'>, group: G, subtree: string, value: string): string {
  const key = `${subtree}.${value}`
  const text = labels.t(key as LabelKey<BackendLabels[G]>)
  return text === `${group}.${key}` ? value : text
}
