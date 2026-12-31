import { clip } from '../core/text.js'
import { minorUnitDigits, toMajorUnits } from '../core/money.js'
import type { EmailBlock } from './blocks.js'
import type { EmailRenderContext, RequestOrigin } from './templates.js'
import { cityName } from '../core/place.js'

// What the packaged emails share beyond the blocks: where a request came
// from, a price and the blocks of one link, public on `nuxt-backend/email` so an
// ejected email (src/convex/email/emails/) and an app's own read the same,
// and a name someone typed with its links taken out, for what fills them.

/** Whether a link can be a button: an absolute web or mail address. A deployment that knows no `SITE_URL` has only the path. */
const ABSOLUTE_LINK = /^(?:https?:\/\/|mailto:)/i

/**
 * The blocks of an email's one link: a button, then the link written out
 * for a mail app that shows no button (the `email.link.fallback` label). A
 * link that is not absolute, such as the bare path a deployment with no
 * `SITE_URL` builds, gets no button, only its text; an empty one gets
 * nothing.
 *
 * @example
 * ```ts
 * blocks: [{ paragraph: intro }, ...linkBlocks(context.link(url), t('email.invite.action'), context)]
 * ```
 */
export function linkBlocks(url: string, label: string, { t }: Pick<EmailRenderContext, 't'>): EmailBlock[] {
  const link = url.trim()
  if (!ABSOLUTE_LINK.test(link)) return link ? [{ note: link }] : []
  return [{ button: { label, url: link } }, { note: `${t('email.link.fallback')}\n${link}` }]
}

/**
 * A price in the reader's language, as the billing provider states it: an
 * `amount` in the currency's smallest unit (`1999` in USD is $19.99, in JPY
 * ¥1,999). Written as the pages write one: no decimals for a whole amount,
 * else every digit the currency has.
 */
export function formatPrice(amount: number, currency: string, locale: string): string {
  const code = currency.toUpperCase() || 'USD'
  const digits = minorUnitDigits(code)
  // Both bounds set, never the runtime's CLDR defaults, which differ between ICU versions.
  const shown = amount % 10 ** digits === 0 ? 0 : digits
  return new Intl.NumberFormat(locale, { style: 'currency', currency: code, minimumFractionDigits: shown, maximumFractionDigits: shown }).format(toMajorUnits(amount, code))
}

/**
 * Where a request came from, in the reader's language: `Requested from
 * Chrome on macOS, near Lisbon, Portugal, on 27 Oct 2026, 14:02 WET.` Each
 * part the request did not give is left out; the time is always there, in
 * the requester's time zone when the host named one, else in UTC. The code
 * emails name it, so a person can tell a request that is not theirs. A
 * city that is not shaped like a city's name, such as a domain or a
 * sentence, is left out too.
 */
export function describeOrigin(origin: RequestOrigin, { t, locale }: Pick<EmailRenderContext, 't' | 'locale'>): string {
  const parts: string[] = []
  const { browser, os } = origin.device ?? {}
  if (browser && os) parts.push(t('email.origin.device', { browser, os }))
  else if (browser || os) parts.push((browser ?? os)!)
  const country = origin.place?.country ? regionName(origin.place.country, locale) : undefined
  const place = [cityName(origin.place?.city), country].filter(Boolean).join(', ')
  if (place) parts.push(t('email.origin.place', { place }))
  const time = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: origin.timeZone ?? 'UTC', timeZoneName: 'short' }).format(origin.at)
  parts.push(t('email.origin.time', { time }))
  return t('email.origin.summary', { details: parts.join(', ') })
}

/** A country's name in `locale`, from its ISO code; the code itself where the runtime has no name for it. */
function regionName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code
  }
  catch {
    return code
  }
}

/** A link with its scheme, or one that starts with `www.`. */
const URL_LIKE = /(?:[a-z][\w+.-]*:\/\/|www\.)\S*/gi
/**
 * What a mail app may turn into a link: two words with a dot and no space
 * between them, in any script and under any top-level domain (new ones are
 * added all the time), with what leads up to an `@` and what follows the
 * domain. An initial ("J.R.") and a number ("v2.0") are no domain's end.
 */
const DOMAIN_LIKE = /(?:[^\s@]*@)?[\p{L}\p{N}\p{M}_-]+(?:\.[\p{L}\p{N}\p{M}_-]+)*\.\p{L}[\p{L}\p{N}\p{M}_-]+(?:[:/?#]\S*)?/gu
/** A dot a mail app would link across. */
const LINKING_DOT = /\.(?=\p{L}[\p{L}\p{N}\p{M}_-])/gu
/** The same dot before a small letter, or one of a script without capitals: a domain is written so, and "St.John" is not. */
const DOMAIN_DOT = /\.(?!\p{Lu})\p{L}[\p{L}\p{N}\p{M}_-]/u
/** How much of a typed name is read: far past what an email shows of one. */
const NAME_READ_MAX = 300
/** The ideographic full stops a domain can hide behind. */
const IDEOGRAPHIC_STOP = /[。｡]/g
/** Format characters (zero-width joiners and the like) that split a domain to slip it past a check. */
const FORMAT_CHARACTERS = /\p{Cf}/gu

/**
 * Words someone typed as an email quotes them: every one kept, with nothing
 * a mail app turns into a link. For what an email has to repeat (what a
 * person declared), where {@link plainName} would leave a part out:
 * "acme.com" reads "acme. com".
 */
export function unlinked(text: string): string {
  return readable(text).replace(/:\/\//g, ': // ').replace(LINKING_DOT, '. ')
}

/** Text as a reader sees it: compatibility forms folded, full-width and ideographic dots made dots, invisible characters gone. */
export function readable(text: string): string {
  return text.normalize('NFKC').replace(IDEOGRAPHIC_STOP, '.').replace(FORMAT_CHARACTERS, '')
}

/**
 * A name someone typed as an email shows it: every link and bare domain
 * taken out, whitespace collapsed, at most `max` characters; `undefined`
 * when nothing is left. An email from the app's domain never carries a
 * link a person put in their name, a workspace's or a gift sender's. A name
 * written without a space ("St.John") gets one after its dot instead. No
 * two words are left joined by a dot, so the cut at `max` makes no domain
 * of a longer one.
 *
 * @example
 * ```ts
 * const workspace = plainName(workspaceName, 60) // 'Security alert: verify at evil.com' → 'Security alert: verify at'
 * ```
 */
export function plainName(name: string | undefined, max: number): string | undefined {
  if (name === undefined) return undefined
  // The first cuts bound the work, which grows with the square of the length (folding can lengthen a name, so one follows it too); what they cut a domain down to is still taken out.
  const read = clip(readable(clip(name, NAME_READ_MAX)), NAME_READ_MAX)
  return clip(withoutLinks(read, ' '), max).trim() || undefined
}

/** One line of text with `gap` in place of every link and bare domain, its whitespace collapsed. */
function withoutLinks(line: string, gap: string): string {
  return line.replace(URL_LIKE, gap).replace(DOMAIN_LIKE, match => DOMAIN_DOT.test(match) ? gap : match.replace(LINKING_DOT, '. ')).replace(/\s+/g, ' ').trim()
}

/** The longest text a quote shows: an email carries the start of a comment, and its button the rest. */
const QUOTE_MAX = 500

/**
 * What someone else wrote, as an email quotes it: its line breaks kept, a
 * `[…]` where a link or a bare domain stood, and at most
 * {@link QUOTE_MAX} characters, with a `…` where it was cut. An email from the
 * app's domain never carries a link a stranger typed.
 *
 * @internal
 */
export function quotedText(text: string): string {
  const read = clip(readable(clip(text, QUOTE_MAX * 2)), QUOTE_MAX * 2)
  const plain = read.split(/\r?\n/).map(line => withoutLinks(line, ' […] ')).join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return plain.length > QUOTE_MAX ? `${clip(plain, QUOTE_MAX - 1).trimEnd()}…` : plain
}
