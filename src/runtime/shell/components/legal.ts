import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef, type Ref } from 'vue'
import { useFetch, useRuntimeConfig } from '#imports'
import { HEALTH_ROUTE } from '../../../convex/core/constants'
import { BROWSER_STORAGE, browserStorageInUse, BUCKETS, capabilityInUse, dataMap, type DataMapGroup, type InUse, isMerchantName, LEGAL_PAGE_KEYS, type LegalDetails, type LegalPageKey, MERCHANTS, purposesInUse, SUBPROCESSORS, subprocessorsInUse } from '../../../convex/auth/account/legal'
import { useBackendConfig } from '../../core/composables/use-backend-config'
import { usePagePath } from '../../core/composables/use-page-path'
import { type LabelGroupOverrides, useLabels } from '../../core/composables/use-labels'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { useApiNamespace } from '../../core/utils/namespace'

// The legal pages, headless: the company details from
// `appConfig.backend.legal`, the app's name, the capabilities it uses (from
// its own health route, `/api/backend/health`, which states each capability
// and nothing about how it is configured), and from them the data map, the
// processors and the stored items to list, with the links between pages.
// `LegalDocument.vue` renders it.

/** The health route's answer, as far as the pages read it. */
interface Health {
  capabilities?: Record<string, string>
  /** The merchant of record billing sells through, while billing is in use. */
  merchant?: string
  /** Whose storage bucket large files go to, when the backend names one. */
  bucket?: string
  /** The withdrawal button is on. */
  withdrawal?: boolean
  /** The services that check content for the app, by processor key. */
  moderation?: string[]
  /** The capabilities the app was built with, whatever their state. */
  uses?: string[]
}

/** The details a page shows, in the order it shows them. */
const DETAIL_KEYS = ['company', 'address', 'contact', 'dpo', 'registration', 'vat', 'phone', 'director', 'capital'] as const satisfies ReadonlyArray<keyof LegalDetails>

/** The details a page names as missing in development: the ones every page needs. */
const NEEDED_KEYS = ['company', 'address', 'contact'] as const satisfies ReadonlyArray<keyof LegalDetails>

/** A processor as a page lists it. */
export interface LegalProcessor {
  /** A package processor's key, or `own:<n>` for the app's own row n. */
  key: keyof typeof SUBPROCESSORS | `own:${number}`
  /** Its own name, as its makers write it. */
  name: string
  agreement: string | null
  /** What it processes: the processor's label, or the app's words for a row of its own. */
  processes: string
  /** Where it keeps the data: the processor's label, or the app's words. */
  location: string
}

/** A stored item as a page lists it. */
export interface LegalStoredItem {
  /** A package item's key, or `own:<n>` for the app's own row n. */
  key: keyof typeof BROWSER_STORAGE | `own:${number}`
  name: string
  kind: 'cookie' | 'httpOnly' | 'localStorage' | 'sessionStorage' | 'push'
  consent: 'necessary' | 'preferences' | 'replay' | 'analytics'
  /** What it is for and how long it lasts: the item's labels, or the app's words for a row of its own. */
  why: string
  lasts: string
}

/** A link to another legal page. */
interface LegalLink {
  key: LegalPageKey
  to: string
}

/**
 * The capabilities the app uses, as its health route states them: awaited
 * in the page's setup, so the server render and a client navigation both
 * show the page once it is known. An app whose backend did not answer names
 * its data capability alone: that is an error here, not a health.
 *
 * @internal
 */
export function useLegalHealth() {
  return useFetch<Health | null>(HEALTH_ROUTE, {
    key: 'backend-legal-health',
    // A failing capability answers 503 with the same health as any other: the body is read either way.
    ignoreResponseError: true,
    transform: (answer) => {
      if (!answer?.capabilities?.auth) throw new Error('[nuxt-backend] The backend did not say which capabilities the app uses.')
      return answer
    },
    // Only what the pages print reaches the payload: an administrator's render also gets `detail`, and a
    // cached public page must not carry it.
    pick: ['capabilities', 'merchant', 'bucket', 'withdrawal', 'moderation', 'uses'],
    default: () => null,
  })
}

/**
 * Everything a legal page fills itself from, given the health
 * {@link useLegalHealth} read. When it cannot reach the backend, every
 * capability counts as in use, so a page lists too much rather than leave
 * a processor out.
 */
export function useLegalDocument(page: LegalPageKey, health: Ref<Health | null | undefined>, overrides?: () => LabelGroupOverrides<'legal'> | undefined) {
  const config = useBackendConfig()
  const labels = useLabels('legal', overrides)
  // BotID runs on the app's own server, which the backend's health cannot see.
  const botDetection = (useRuntimeConfig().public.backend as { botDetection?: boolean } | undefined)?.botDetection === true
  const inUse: InUse = (capability, connected) => (capability === 'protection' && botDetection) || capabilityInUse(health.value, capability, connected)

  const details = computed<LegalDetails>(() => Object.fromEntries(DETAIL_KEYS.flatMap((key) => {
    const value = config.legal?.[key]?.trim()
    return value ? [[key, value]] : []
  })))
  /** The app as the pages name it: the brand, else "this app". */
  const app = computed(() => config.brand?.name || labels.t('thisApp'))
  /** The `appConfig.backend.legal` keys still unset that this page would show. */
  const missing = computed(() => {
    if (page === 'subprocessors') return []
    const keys: string[] = NEEDED_KEYS.filter(key => !details.value[key])
    // A host that takes reports names its points of contact under the Digital Services Act (Art. 11 and 12), with their languages.
    if (page === 'terms' && paths.report.value) {
      const points = config.legal?.contactPoints
      if (!points?.authorities?.trim()) keys.push('contactPoints.authorities')
      if (!points?.languages?.some(code => code.trim())) keys.push('contactPoints.languages')
    }
    return keys
  })

  const groups: ComputedRef<DataMapGroup[]> = computed(() => dataMap(inUse))
  // An app on another host names it, where it runs the app and its agreement, in place of Vercel's row.
  const host = computed(() => {
    const { name, location, agreement } = config.legal?.host ?? {}
    return name?.trim() && location?.trim() ? { name: name.trim(), location: location.trim(), agreement: agreement?.trim() || null } : null
  })
  /** The host as a legal notice names it: its name, address and phone, once the app gives an address or a phone. */
  const hostLine = computed(() => hostLineOf(config.legal?.host))
  /** The merchant of record billing sells through, as the backend states it; `null` when it could not say. */
  const seller = computed(() => {
    const name = health.value?.merchant
    return isMerchantName(name) ? name : null
  })
  // A health that says nothing of AI (the backend could not be reached) names no checker either: all of them count.
  const checkers = computed(() => (health.value?.capabilities?.ai ? health.value.moderation ?? [] : undefined))
  // Whose bucket large files are in, as the backend states it; a backend that could not say counts Cloudflare's.
  const hasBucket = computed(() => !health.value || Boolean(health.value.bucket))
  const bucketRow = computed((): { name: string, agreement?: string } => (health.value?.bucket === 's3' ? BUCKETS.s3 : BUCKETS.r2))
  /** The row of a merchant of record that isn't Polar, or of one the backend could not name. */
  function merchantRow(): Pick<LegalProcessor, 'name' | 'agreement' | 'location'> {
    const merchant: { name: string, agreement?: string } | null = seller.value && MERCHANTS[seller.value]
    const location = merchant ? labels.t('merchantLocation', { merchant: merchant.name }) : labels.t('processors.billing.location')
    return { name: merchant?.name ?? labels.t('merchantUnnamed'), agreement: merchant?.agreement ?? null, location: config.legal?.locations?.billing?.trim() || location }
  }
  const processors = computed<LegalProcessor[]>(() => [
    ...subprocessorsInUse(inUse, checkers.value, hasBucket.value).map((key): LegalProcessor => {
      const processes = labels.t(`processors.${key}.processes`)
      if (key === 'host' && host.value) return { key, ...host.value, processes }
      if (key === 'billing' && seller.value !== 'polar') return { key, ...merchantRow(), processes }
      const processor: { name: string, agreement?: string } = key === 'bucket' ? bucketRow.value : SUBPROCESSORS[key]
      return { key, name: processor.name, agreement: processor.agreement ?? null, processes, location: config.legal?.locations?.[key]?.trim() || labels.t(`processors.${key}.location`) }
    }),
    ...(config.legal?.processors ?? []).filter(row => row.name?.trim()).map((row, index): LegalProcessor => ({ key: `own:${index}`, name: row.name, agreement: row.agreement?.trim() || null, processes: row.processes, location: row.location })),
  ])
  const storage = computed<LegalStoredItem[]>(() => [
    ...browserStorageInUse(inUse).map((key): LegalStoredItem => {
      const item = BROWSER_STORAGE[key]
      return { key, name: item.name, kind: item.kind === 'cookie' && item.httpOnly ? 'httpOnly' : item.kind, consent: item.consent, why: labels.t(`storage.${key}.why`), lasts: labels.t(`storage.${key}.lasts`) }
    }),
    ...(config.legal?.storage ?? []).filter(row => row.name?.trim()).map((row, index): LegalStoredItem => ({ key: `own:${index}`, name: row.name, kind: row.kind, consent: row.consent ?? 'necessary', why: row.why, lasts: row.lasts })),
  ])
  /** The users' point of contact is `legal.contact` itself: the terms page names it once, in a sentence. */
  const usersIsContact = computed(() => {
    const users = config.legal?.contactPoints?.users?.trim()
    return !users || users === config.legal?.contact?.trim()
  })
  /** The consumer mediator, while the app names one. */
  const mediator = computed(() => {
    const name = config.legal?.mediator?.name?.trim()
    return name ? { name, url: config.legal?.mediator?.url?.trim() || null } : null
  })
  /** The app sells: billing has its keys. */
  const billing = computed(() => inUse('billing', true))
  const versions = useConsentVersions()
  const ai = computed(() => inUse('ai'))

  const paths = {
    privacy: usePagePath('privacy'),
    terms: usePagePath('terms'),
    subprocessors: usePagePath('subprocessors'),
    accessibility: usePagePath('accessibility'),
    security: usePagePath('security'),
    profile: usePagePath('profile'),
    report: usePagePath('report'),
    cancel: usePagePath('cancel'),
  }
  /** The other legal pages the app serves, for the links under each. */
  const links = computed<LegalLink[]>(() => LEGAL_PAGE_KEYS.filter(key => key !== page).flatMap((key) => {
    const to = paths[key].value
    return to ? [{ key, to }] : []
  }))

  return {
    ...labels,
    /** The words, as one `useLabels` return. */
    labels,
    page,
    details,
    app,
    missing,
    /** Show the development note naming the unset keys. */
    showMissing: computed(() => import.meta.dev && missing.value.length > 0),
    groups,
    /** What the app uses personal data for, each with its legal basis; reports only while it takes them. */
    purposes: computed(() => purposesInUse(inUse, config.legal?.bases).filter(({ key }) => key !== 'reports' || Boolean(paths.report.value))),
    processors,
    storage,
    billing,
    /** The withdrawal button is on: the terms say where it is. */
    withdrawal: computed(() => health.value?.withdrawal === true),
    ai,
    mediator,
    usersIsContact,
    hostLine,
    /** The version of this page's document, as `defineBackend({ account: { consents } })` declares it; null without one. */
    version: computed(() => (page === 'privacy' || page === 'terms' ? versions.version(page) : null)),
    /** The merchant of record's name and its terms for buyers, while billing is in use; "Our payment provider" when the backend could not say which. */
    merchant: computed(() => {
      if (!billing.value) return null
      const merchant: { name: string, agreement?: string } | null = seller.value && MERCHANTS[seller.value]
      return { name: merchant?.name ?? labels.t('merchantUnnamed'), terms: merchant?.agreement ?? null }
    }),
    paths,
    links,
  }
}

/** What {@link useLegalDocument} returns. */
export type LegalDocument = ReturnType<typeof useLegalDocument>

/** What `getConsentTerms` says of the documents an app declares. */
interface ConsentDocuments {
  documents?: Array<{ kind: string, version: string }>
}

/** The function the versions come from. */
interface ConsentDocumentsApi {
  getConsentTerms?: FunctionReference<'query', 'public', Record<string, never>, ConsentDocuments>
}

/**
 * The versions of the documents `defineBackend({ account: { consents } })` declares, by
 * kind, live from `getConsentTerms`: the version the consent ledger records
 * when someone agrees, so a page prints the same one. `null` for a kind
 * the app does not declare, and until the deployment answers.
 *
 * @internal
 */
export function useConsentVersions() {
  const api = useApiNamespace<ConsentDocumentsApi>('account')
  const read = useLiveQuery(api?.getConsentTerms, () => ({}))
  return {
    version: (kind: string): string | null => read.data.value?.documents?.find(document => document.kind === kind)?.version ?? null,
    isLoading: read.isLoading,
    isReady: read.isReady,
    error: read.error,
  }
}

/**
 * A legal table's state when it stands alone, in a page of the app's or a
 * Content page: the health read starts here, and shares its key with the
 * packaged pages', so a table inside one reads what the page already has.
 * Not awaited: a server render waits for it, and a navigation lists every
 * capability until it lands.
 *
 * @internal
 */
export function useLegalTable(labels: () => LabelGroupOverrides<'legal'> | undefined): { document: LegalDocument, isLoading: ComputedRef<boolean>, isReady: ComputedRef<boolean>, error: ComputedRef<BackendError | null> } {
  const health = useLegalHealth()
  return {
    document: useLegalDocument('privacy', health.data, labels),
    isLoading: computed(() => health.status.value === 'pending' || health.status.value === 'idle'),
    isReady: computed(() => health.status.value === 'success'),
    error: computed(() => (health.error.value ? failureOf(health.error.value) : null)),
  }
}

/** The host's name, address and phone in one line, once the app gives an address or a phone; `null` otherwise. */
export function hostLineOf(host: { name?: string, address?: string, phone?: string } | undefined): string | null {
  const parts = [host?.name, host?.address, host?.phone].map(part => part?.trim()).filter((part): part is string => Boolean(part))
  return host?.address?.trim() || host?.phone?.trim() ? parts.join(', ') : null
}
