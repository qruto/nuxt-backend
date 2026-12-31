import { computed, type ComputedRef, type MaybeRefOrGetter, toValue } from 'vue'
import { useBackendConfig } from '../../core/composables/use-backend-config'
import { type LabelGroupOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { contactHref } from '../../core/utils/contact-href'
import { displayName } from '../../core/utils/format'
import type { BackendError } from '../../core/utils/backend-error'
import { hostLineOf, type LegalProcessor, type LegalStoredItem, useConsentVersions, useLegalTable } from '../components/legal'

// The headless composables of the legal components: each returns what its
// component renders, from `appConfig.backend.legal`, the capabilities the
// app uses and the documents it declares.

export type { LegalProcessor, LegalStoredItem } from '../components/legal'

/** Options every legal composable takes. */
export interface UseLegalOptions {
  /** Copy, over `appConfig.backend.labels.legal` and the translations. */
  labels?: MaybeRefOrGetter<LabelGroupOverrides<'legal'> | undefined>
}

/** Where the read of the capabilities the app uses stands. */
export interface UseLegalReadState {
  /** `true` until the deployment says which capabilities the app uses. */
  isLoading: ComputedRef<boolean>
  /** `true` once it has said. */
  isReady: ComputedRef<boolean>
  /** Why it could not be read, or `null`. The table then counts every capability as in use, so it lists too much rather than too little. */
  error: ComputedRef<BackendError | null>
}

export interface UseLegalProcessorsReturn extends UseLegalReadState {
  /** Each processor the app hands personal data to: the ones of the capabilities it uses, then the app's own (`appConfig.backend.legal.processors`). */
  processors: ComputedRef<LegalProcessor[]>
  /** The table's words. */
  labels: UseLabelsReturn<'legal'>
}

/**
 * `<LegalProcessors>` without its markup: the processors an app hands
 * personal data to, each with what it handles, where, and its agreement.
 *
 * @example
 * ```ts
 * import { useLegalProcessors } from '#backend/headless'
 *
 * const { processors } = useLegalProcessors()
 * ```
 */
export function useLegalProcessors(options: UseLegalOptions = {}): UseLegalProcessorsReturn {
  const { document, isLoading, isReady, error } = useLegalTable(() => toValue(options.labels))
  return { processors: document.processors, isLoading, isReady, error, labels: document.labels }
}

export interface UseLegalStorageReturn extends UseLegalReadState {
  /** Each cookie and browser-storage item the app keeps: what it is, why, how long, and whether it needs consent. */
  storage: ComputedRef<LegalStoredItem[]>
  /** The table's words. */
  labels: UseLabelsReturn<'legal'>
}

/**
 * `<LegalStorage>` without its markup: the cookies and the browser storage
 * an app keeps, for its cookie notice.
 *
 * @example
 * ```ts
 * import { useLegalStorage } from '#backend/headless'
 *
 * const { storage } = useLegalStorage()
 * ```
 */
export function useLegalStorage(options: UseLegalOptions = {}): UseLegalStorageReturn {
  const { document, isLoading, isReady, error } = useLegalTable(() => toValue(options.labels))
  return { storage: document.storage, isLoading, isReady, error, labels: document.labels }
}

/** A detail `<LegalDetail>` prints. */
export type LegalDetailField = 'company' | 'address' | 'contact' | 'dpo' | 'registration' | 'vat' | 'phone' | 'director' | 'capital' | 'mediator' | 'host'

/** What `useLegalDetail` returns: the text, the link it is, and in development the note for an unset field. */
export interface UseLegalDetailReturn {
  /** The detail, or `null` while the app has not set it. */
  text: string | null
  /** The detail as a link: `mailto:` or a URL for the contact and the data protection officer, `tel:` for the phone, the mediator's site. */
  href: string | null
  /** The link leaves the site: it opens in a new tab. */
  external: boolean
  /** In development, what to set for an unset detail; `null` otherwise. */
  unsetNote: string | null
}

/**
 * `<LegalDetail>` without its markup: one company detail from
 * `appConfig.backend.legal`. The contact and the data protection officer are
 * links when they are an address or a URL. The mediator is its name, linking
 * to its site.
 *
 * @example
 * ```ts
 * import { useLegalDetail } from '#backend/headless'
 *
 * const contact = useLegalDetail('contact')
 * ```
 */
export function useLegalDetail(field: MaybeRefOrGetter<LegalDetailField>, options: UseLegalOptions = {}): ComputedRef<UseLegalDetailReturn> {
  const config = useBackendConfig()
  const { t } = useLabels('legal', () => toValue(options.labels))
  return computed(() => {
    const legal = config.legal ?? {}
    const key = toValue(field)
    const unset: UseLegalDetailReturn = { text: null, href: null, external: false, unsetNote: import.meta.dev ? t('unset', { fields: key }) : null }
    if (key === 'host') {
      const text = hostLineOf(legal.host)
      return text ? { text, href: null, external: false, unsetNote: null } : unset
    }
    if (key === 'mediator') {
      const name = legal.mediator?.name?.trim()
      const url = legal.mediator?.url?.trim() || null
      return name ? { text: name, href: url, external: Boolean(url), unsetNote: null } : unset
    }
    const text = legal[key]?.trim()
    if (!text) return unset
    const href = key === 'contact' || key === 'dpo' ? contactHref(text) : key === 'phone' ? `tel:${text.replace(/[^+\d]/g, '')}` : null
    return { text, href, external: Boolean(href?.startsWith('http')), unsetNote: null }
  })
}

/** What `useLegalVersion` returns. */
export interface UseLegalVersionReturn {
  /** The version `defineBackend({ account: { consents } })` declares for the kind: `undefined` while it loads and after a failed read, `null` when the app declares none. */
  text: ComputedRef<string | null | undefined>
  /** In development, the note for a kind the app does not declare; `null` otherwise. */
  unsetNote: ComputedRef<string | null>
  /** `true` until the deployment answers. */
  isLoading: ComputedRef<boolean>
  /** `true` once it has answered. */
  isReady: ComputedRef<boolean>
  /** Why the versions could not be read, or `null`. */
  error: ComputedRef<BackendError | null>
}

/**
 * `<LegalVersion>` without its markup: the version of one consent kind, the
 * one the consent ledger records when someone agrees.
 *
 * @example
 * ```ts
 * import { useLegalVersion } from '#backend/headless'
 *
 * const { text } = useLegalVersion('terms')
 * ```
 */
export function useLegalVersion(kind: MaybeRefOrGetter<string>, options: UseLegalOptions = {}): UseLegalVersionReturn {
  const versions = useConsentVersions()
  const { t } = useLabels('legal', () => toValue(options.labels))
  const text = computed(() => (versions.isReady.value ? versions.version(toValue(kind)) : undefined))
  return {
    text,
    unsetNote: computed(() => (import.meta.dev && text.value === null ? t('versionUnset', { kind: toValue(kind) }) : null)),
    isLoading: versions.isLoading,
    isReady: versions.isReady,
    error: versions.error,
  }
}

/** One point of contact as `<LegalContactPoints>` lists it. */
export interface LegalContactPoint {
  /** Who it is for. */
  key: 'authorities' | 'users'
  contact: string
  /** The contact as a link: `mailto:` for an address, the URL itself, or none. */
  href: string | null
}

export interface UseLegalContactPointsOptions extends UseLegalOptions {
  /** Points to leave out, for a page that names them already. */
  except?: MaybeRefOrGetter<ReadonlyArray<LegalContactPoint['key']> | undefined>
}

export interface UseLegalContactPointsReturn {
  /** The points the app names: the authorities', then the users' (`legal.contact` when it names none of its own). */
  points: ComputedRef<LegalContactPoint[]>
  /** The languages the points answer in, by name in the reader's language. */
  languages: ComputedRef<string[]>
  /** The app's name, or "this app". */
  app: ComputedRef<string>
  /** The list's words. */
  labels: UseLabelsReturn<'legal'>
}

/**
 * `<LegalContactPoints>` without its markup: the contacts the EU Digital
 * Services Act asks every host to name. One is for authorities (Art. 11) and
 * one for the people who use the app (Art. 12), from
 * `appConfig.backend.legal.contactPoints`.
 *
 * @example
 * ```ts
 * import { useLegalContactPoints } from '#backend/headless'
 *
 * const { points, languages } = useLegalContactPoints({ except: ['users'] })
 * ```
 */
export function useLegalContactPoints(options: UseLegalContactPointsOptions = {}): UseLegalContactPointsReturn {
  const config = useBackendConfig()
  const labels = useLabels('legal', () => toValue(options.labels))
  const points = computed<LegalContactPoint[]>(() => {
    const declared = config.legal?.contactPoints
    const except = toValue(options.except) ?? []
    // A blank users' point is `legal.contact`, as `usersIsContact` reads it.
    const found: Array<[LegalContactPoint['key'], string | undefined]> = [['authorities', declared?.authorities], ['users', declared?.users?.trim() || config.legal?.contact]]
    return found.flatMap(([key, value]) => {
      const contact = value?.trim()
      return contact && !except.includes(key) ? [{ key, contact, href: contactHref(contact) }] : []
    })
  })
  const languages = computed(() => (config.legal?.contactPoints?.languages ?? []).flatMap((code) => {
    const tag = code.trim()
    return tag ? [displayName(tag, 'language', labels.locale.value)] : []
  }))
  const app = computed(() => config.brand?.name || labels.t('thisApp'))
  return { points, languages, app, labels }
}

/** One automated tool that checks content. */
export interface LegalModerationTool {
  key: string
  name: string
  /** What it checks. */
  checks: string
  /** Its verdict takes effect on its own; otherwise a person reviews it. */
  decides: boolean
}

export interface UseLegalModerationReturn {
  /** The tools `appConfig.backend.legal.moderation` names, each with a name and what it checks. */
  tools: ComputedRef<LegalModerationTool[]>
  /** The statement's words. */
  labels: UseLabelsReturn<'legal'>
}

/**
 * `<LegalModeration>` without its markup: the automated tools that check
 * content, from `appConfig.backend.legal.moderation`. Each says whether its
 * verdict takes effect on its own or waits for a person (DSA Art. 14).
 *
 * @example
 * ```ts
 * import { useLegalModeration } from '#backend/headless'
 *
 * const { tools } = useLegalModeration()
 * ```
 */
export function useLegalModeration(options: UseLegalOptions = {}): UseLegalModerationReturn {
  const config = useBackendConfig()
  const labels = useLabels('legal', () => toValue(options.labels))
  const tools = computed(() => (config.legal?.moderation ?? []).filter(tool => tool.name?.trim() && tool.checks?.trim()).map((tool, index) => ({ key: `tool:${index}`, name: tool.name.trim(), checks: tool.checks.trim(), decides: tool.decides === true })))
  return { tools, labels }
}
