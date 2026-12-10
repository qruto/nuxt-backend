import { describe, expect, it } from 'vitest'
import { DATE_AND_TIME, displayName, formatDate, formatList, formatListParts, formatMoney, formatNumber, formatPercent, pluralRule, toDate } from '../../src/runtime/core/utils/format'
import { activeIntlLocale } from '../../src/runtime/core/utils/active-locale'
import { inRuntimeLocale } from '../helpers/runtime-locale'

// The one formatter module (src/runtime/core/utils/format.ts): everything
// the package writes through `Intl`. Each function formats in the locale it
// is handed, in English without one, and in English for a tag `Intl`
// refuses, never in the runtime's default. Money has its own file,
// billing-money.test.ts.

const NOON = Date.parse('2027-02-01T12:00:00Z')

describe('toDate', () => {
  it('reads an ISO string, an epoch number and a Date', () => {
    expect(toDate('2027-02-01T12:00:00Z')?.getTime()).toBe(NOON)
    expect(toDate(NOON)?.getTime()).toBe(NOON)
    expect(toDate(new Date(NOON))?.getTime()).toBe(NOON)
  })

  it('answers null for nothing, for another type and for a date that will not parse', () => {
    expect(toDate(null)).toBeNull()
    expect(toDate(undefined)).toBeNull()
    expect(toDate({})).toBeNull()
    expect(toDate('not a date')).toBeNull()
    expect(toDate(new Date(Number.NaN))).toBeNull()
  })
})

describe('formatNumber', () => {
  it('groups a number the way the locale does', () => {
    expect(formatNumber(1234567.5, undefined, 'en-US')).toBe('1,234,567.5')
    expect(formatNumber(1234567.5, undefined, 'de-DE')).toBe('1.234.567,5')
  })

  it('takes Intl.NumberFormat options, for an amount already in major units', () => {
    expect(formatNumber(0.0125, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 }, 'en-US')).toBe('$0.0125')
    expect(formatNumber(20, { style: 'currency', currency: 'EUR' }, 'de-DE')).toBe('20,00 €')
  })

  it('formats in English for a tag Intl refuses, and without a locale', async () => {
    await inRuntimeLocale('de-DE', () => {
      expect(formatNumber(1234.5, undefined, 'not a tag')).toBe('1,234.5')
      expect(formatNumber(1234.5)).toBe('1,234.5')
    })
  })

  it('falls back to the bare number for options Intl refuses', () => {
    expect(formatNumber(12.5, { style: 'currency', currency: 'not-a-code' }, 'en-US')).toBe('12.5')
  })
})

describe('formatPercent', () => {
  it('writes a ratio as a percentage, one decimal at most unless told', () => {
    expect(formatPercent(0.1234, undefined, 'en-US')).toBe('12.3%')
    expect(formatPercent(0.1234, 2, 'en-US')).toBe('12.34%')
    expect(formatPercent(0.5, 1, 'de-DE')).toBe('50 %')
    expect(formatPercent(0, 1, 'en-US')).toBe('0%')
  })

  it('formats in English for a tag Intl refuses', async () => {
    await inRuntimeLocale('de-DE', () => {
      expect(formatPercent(0.25, 1, 'not a tag')).toBe('25%')
    })
  })
})

describe('formatDate', () => {
  it('writes a date in the locale named', () => {
    expect(formatDate(NOON, { dateStyle: 'long', timeZone: 'UTC' }, 'en-US')).toBe('February 1, 2027')
    expect(formatDate(NOON, { dateStyle: 'long', timeZone: 'UTC' }, 'fr')).toBe('1 février 2027')
    expect(formatDate('2027-02-01T12:00:00Z', { dateStyle: 'medium', timeZone: 'UTC' }, 'de-DE')).toBe('01.02.2027')
  })

  it('writes the date alone, in numbers, without options', () => {
    expect(formatDate(NOON, { timeZone: 'UTC' }, 'en-US')).toBe('2/1/2027')
    expect(formatDate(NOON, undefined, 'en-US')).toBe(new Date(NOON).toLocaleDateString('en-US'))
  })

  it('writes a date with its time as Date#toLocaleString does', () => {
    for (const locale of ['en-US', 'de-DE', 'ja-JP']) {
      expect(formatDate(NOON, DATE_AND_TIME, locale)).toBe(new Date(NOON).toLocaleString(locale))
    }
    expect(formatDate(NOON, { ...DATE_AND_TIME, timeZone: 'UTC' }, 'en-US')).toBe('2/1/2027, 12:00:00 PM')
  })

  it('formats in English for a tag Intl refuses, and without a locale', async () => {
    await inRuntimeLocale('de-DE', () => {
      expect(formatDate(NOON, { dateStyle: 'medium', timeZone: 'UTC' }, 'not a tag')).toBe('Feb 1, 2027')
      expect(formatDate(NOON, { dateStyle: 'medium', timeZone: 'UTC' })).toBe('Feb 1, 2027')
    })
  })

  it('hands back a string that will not parse, and nothing for no value', () => {
    expect(formatDate('next week', { dateStyle: 'medium' }, 'en-US')).toBe('next week')
    expect(formatDate(null, { dateStyle: 'medium' }, 'en-US')).toBe('')
    expect(formatDate(undefined)).toBe('')
  })

  it('falls back to the ISO form for options Intl refuses: the date alone unless they show a time', () => {
    expect(formatDate(NOON, { timeZone: 'Nowhere/Never' }, 'en-US')).toBe('2027-02-01')
    expect(formatDate(NOON, { timeStyle: 'short', timeZone: 'Nowhere/Never' }, 'en-US')).toBe('2027-02-01T12:00:00.000Z')
    expect(formatDate(NOON, { hour: 'numeric', timeZone: 'Nowhere/Never' }, 'en-US')).toBe('2027-02-01T12:00:00.000Z')
  })
})

describe('formatList', () => {
  it('joins a list the way the locale does', () => {
    expect(formatList(['Pro', 'Ultra', 'Team'], 'conjunction', 'en-US')).toBe('Pro, Ultra, and Team')
    expect(formatList(['Pro', 'Ultra'], 'disjunction', 'en-US')).toBe('Pro or Ultra')
    expect(formatList(['Pro', 'Ultra'], 'disjunction', 'de-DE')).toBe('Pro oder Ultra')
    expect(formatList(['Pro'], 'conjunction', 'en-US')).toBe('Pro')
    expect(formatList([], 'conjunction', 'en-US')).toBe('')
  })

  it('joins in English for a tag Intl refuses, and without a locale', async () => {
    await inRuntimeLocale('de-DE', () => {
      expect(formatList(['a', 'b'], 'conjunction', 'not a tag')).toBe('a and b')
      expect(formatList(['a', 'b'])).toBe('a and b')
    })
  })

  it('hands the pieces to markup that renders each item as a node', () => {
    expect(formatListParts(['0', '1'], 'conjunction', 'en-US')).toEqual([
      { type: 'element', value: '0' },
      { type: 'literal', value: ' and ' },
      { type: 'element', value: '1' },
    ])
    expect(formatListParts(['0', '1'], 'conjunction', 'fr').map(part => part.value).join('')).toBe('0 et 1')
  })
})

describe('pluralRule', () => {
  it('names the plural form the locale uses for a count', () => {
    expect(pluralRule(1, 'en-US')).toBe('one')
    expect(pluralRule(2, 'en-US')).toBe('other')
    expect(pluralRule(3, 'pl')).toBe('few')
    expect(pluralRule(5, 'pl')).toBe('many')
  })

  it('uses English for a tag Intl refuses, and without a locale', async () => {
    await inRuntimeLocale('pl-PL', () => {
      expect(pluralRule(3, 'not a tag')).toBe('other')
      expect(pluralRule(3)).toBe('other')
    })
  })
})

describe('displayName', () => {
  it('names a language, a region and a currency in the locale', () => {
    expect(displayName('fr', 'language', 'en-US')).toBe('French')
    expect(displayName('fr', 'language', 'de-DE')).toBe('Französisch')
    expect(displayName('EUR', 'currency', 'en-US')).toBe('Euro')
    expect(displayName('US', 'region', 'fr')).toBe('États-Unis')
  })

  it('hands back the code when Intl has no name for it, or refuses it', () => {
    expect(displayName('ZZZ', 'currency', 'en-US')).toBe('ZZZ')
    expect(displayName('not a code', 'language', 'en-US')).toBe('not a code')
  })

  it('names in English for a tag Intl refuses, and without a locale', async () => {
    await inRuntimeLocale('de-DE', () => {
      expect(displayName('fr', 'language', 'not a tag')).toBe('French')
      expect(displayName('fr', 'language')).toBe('French')
    })
  })
})

describe('formatMoney', () => {
  it('is the auto-imported formatter: minor units and an ISO code, in two locales and for an unknown tag', async () => {
    expect(formatMoney(1999, 'usd', 'en-US')).toBe('$19.99')
    expect(formatMoney(1999, 'eur', 'de-DE')).toBe('19,99 €')
    await inRuntimeLocale('de-DE', () => {
      expect(formatMoney(1999, 'usd', 'not a tag')).toBe('$19.99')
    })
  })
})

describe('an app without @nuxtjs/i18n', () => {
  // The package's own words are English without i18n, and so are its numbers
  // and dates: never the visitor's runtime default, which a server render and
  // the browser read apart. 0.6 formatted some of them in that default.
  it('formats money and a date in English, whatever the runtime\'s own default', async () => {
    await inRuntimeLocale('de-DE', () => {
      // The runtime's default is German here: what an inline `Intl` call wrote.
      expect(new Intl.NumberFormat(undefined, { style: 'currency', currency: 'EUR' }).format(19.99).replace(/\s/g, ' ')).toBe('19,99 €')
      expect(new Date(NOON).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' })).toBe('01.02.2027')
      // No i18n, so no active locale: the package writes English.
      expect(activeIntlLocale()).toBeUndefined()
      expect(formatMoney(1999, 'eur')).toBe('€19.99')
      expect(formatDate(NOON, { dateStyle: 'medium', timeZone: 'UTC' })).toBe('Feb 1, 2027')
    })
  })
})
