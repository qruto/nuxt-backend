// Every value the package writes for a person through `Intl`: money, numbers,
// dates, lists, plural forms and display names. One rule for all of them: the
// locale is the one a caller passes, else the app's active `@nuxtjs/i18n`
// locale, else English, and never the visitor's own, so a server render and
// the browser write alike. A tag `Intl` refuses falls back to English instead
// of throwing mid-render.

import { minorUnitDigits } from '../../../convex/core/money.js'
import { activeIntlLocale } from './active-locale'
import { inLocale } from './intl'

/**
 * A timestamp as a `Date`, or `null` for one that will not parse. Provider
 * timestamps reach the client as ISO strings (the component's cache stores
 * them that way) but as epoch numbers when an action forwards the SDK's
 * `Date` through Convex's JSON wire. Accept both, and never hand a component
 * an `Invalid Date`.
 */
export function toDate(value: unknown): Date | null {
  if (value == null) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/**
 * Formats money the way the provider states it: a minor-unit integer and an
 * ISO currency code. It writes in `locale`, else the app's active
 * `@nuxtjs/i18n` locale, else English. It never uses the visitor's own
 * locale, so a server render and the browser write the amount alike.
 *
 * The minor unit is the one the provider states the currency in: cents for
 * USD and EUR (`1999` is $19.99). HUF and ISK count in hundredths too
 * (`500000` is HUF 5,000). For JPY it is the yen itself (`1999` is ¥1,999),
 * and for KWD a fils (three digits).
 *
 * A whole amount shows no decimals. Without a currency the amount counts in
 * cents. An unknown code falls back to the bare amount instead of throwing
 * mid-render.
 */
export function formatMoney(amount: number, currency?: string | null, locale: string | undefined = activeIntlLocale()): string {
  const digits = currency ? minorUnitDigits(currency) : 2
  const value = amount / 10 ** digits
  const whole = amount % 10 ** digits === 0
  if (currency) {
    try {
      return inLocale(locale, tag => new Intl.NumberFormat(tag, {
        style: 'currency',
        currency,
        // Both bounds set: the default ones come from the runtime's CLDR data, which writes HUF
        // with two decimals in one ICU and none in the next, so a server render and the browser would differ.
        minimumFractionDigits: whole ? 0 : digits,
        maximumFractionDigits: whole ? 0 : digits,
      }).format(value))
    }
    catch {
      // Unknown currency code — fall through to the bare amount.
    }
  }
  return whole ? String(value) : value.toFixed(digits)
}

/**
 * A price per unit — one credit's share of a pack, a fraction of a cent —
 * in minor units, with as many decimals as it takes (two past the
 * currency's own) to tell two packs apart.
 *
 * @internal
 */
export function formatUnitPrice(amount: number, currency: string, locale: string | undefined = activeIntlLocale()): string {
  const digits = minorUnitDigits(currency)
  const value = amount / 10 ** digits
  try {
    return inLocale(locale, tag => new Intl.NumberFormat(tag, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits + 2 }).format(value))
  }
  catch {
    return value.toFixed(digits + 2).replace(/0{1,2}$/, '')
  }
}

/**
 * A number the way the locale groups and writes it. `options` are
 * `Intl.NumberFormat`'s, for a count with a unit or an amount already in
 * major units; an option `Intl` refuses (an unknown currency code) falls
 * back to the bare number.
 *
 * @internal
 */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions, locale: string | undefined = activeIntlLocale()): string {
  try {
    return inLocale(locale, tag => new Intl.NumberFormat(tag, options).format(value))
  }
  catch {
    return String(value)
  }
}

/**
 * A ratio as a percentage: `0.125` is "12.5%". `digits` is the most
 * decimals it shows.
 *
 * @internal
 */
export function formatPercent(ratio: number, digits = 1, locale: string | undefined = activeIntlLocale()): string {
  try {
    return inLocale(locale, tag => new Intl.NumberFormat(tag, { style: 'percent', maximumFractionDigits: digits }).format(ratio))
  }
  catch {
    return `${Number((ratio * 100).toFixed(digits))}%`
  }
}

/**
 * The options that write a date with its time, as `Date#toLocaleString`
 * does: `formatDate(at, DATE_AND_TIME)`.
 *
 * @internal
 */
export const DATE_AND_TIME: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }

/**
 * A timestamp the way `locale`, else the app's active locale, else English
 * writes it: the raw string if it will not parse, and its ISO form if `Intl`
 * cannot format it at all (the date alone when `options` show no time).
 * Without `options` it writes the date alone, in numbers.
 *
 * @internal
 */
export function formatDate(value: unknown, options: Intl.DateTimeFormatOptions = {}, locale: string | undefined = activeIntlLocale()): string {
  const date = toDate(value)
  if (!date) return typeof value === 'string' ? value : ''
  try {
    return inLocale(locale, tag => new Intl.DateTimeFormat(tag, options).format(date))
  }
  catch {
    const iso = date.toISOString()
    return options.timeStyle || options.hour ? iso : iso.slice(0, 10)
  }
}

/** One piece of a written list: an item, or the words and commas between two. */
export interface ListPart {
  type: 'element' | 'literal'
  value: string
}

/**
 * A list as its pieces, for markup that renders each item as a node of its
 * own: the items in order as `element`s, with the locale's commas and "and"
 * between them as `literal`s.
 *
 * @internal
 */
export function formatListParts(items: readonly string[], type: 'conjunction' | 'disjunction' = 'conjunction', locale: string | undefined = activeIntlLocale()): ListPart[] {
  return inLocale(locale, tag => new Intl.ListFormat(tag, { style: 'long', type }).formatToParts(items))
}

/**
 * A list the way the locale writes one: "a, b, and c", or "a, b, or c" as
 * a `disjunction`.
 *
 * @internal
 */
export function formatList(items: readonly string[], type: 'conjunction' | 'disjunction' = 'conjunction', locale: string | undefined = activeIntlLocale()): string {
  return formatListParts(items, type, locale).map(part => part.value).join('')
}

/**
 * The plural form the locale uses for a count (`one`, `few`, `other`, …),
 * to pick a label by.
 *
 * @internal
 */
export function pluralRule(count: number, locale: string | undefined = activeIntlLocale()): Intl.LDMLPluralRule {
  return inLocale(locale, tag => new Intl.PluralRules(tag).select(count))
}

/**
 * A word as a heading writes it: its first letter a capital, by the
 * locale's rules.
 *
 * @internal
 */
export function capitalized(word: string, locale: string | undefined = activeIntlLocale()): string {
  return inLocale(locale, tag => word.charAt(0).toLocaleUpperCase(tag)) + word.slice(1)
}

/**
 * The name the locale gives a language, a region or a currency ("French",
 * "Euro"), or the code itself when `Intl` knows none for it.
 *
 * @internal
 */
export function displayName(code: string, type: 'language' | 'region' | 'currency', locale: string | undefined = activeIntlLocale()): string {
  try {
    return inLocale(locale, tag => new Intl.DisplayNames([tag], { type }).of(code)) ?? code
  }
  catch {
    return code
  }
}
