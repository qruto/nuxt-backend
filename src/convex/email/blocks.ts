import { plainName, quotedText } from './helpers.js'
import { escapeHtml } from './html.js'
import type { ResolvedEmailTheme } from './theme.js'

// The parts every packaged email is made of, as data: a kicker, a heading,
// paragraphs, a picture, a quote, a code, a button, a note. The layout renders
// each one in the theme, escaped, with a plain-text version written beside it, so an app's
// own emails look like the package's without hand-written HTML.

/**
 * One part of an email's body. Every value is text: the layout escapes it,
 * so a title a user typed cannot put markup into the email.
 *
 * - `{ kicker }`: a short label above the heading, in the accent color.
 * - `{ heading }`: the email's title.
 * - `{ paragraph }`: a paragraph of text; a line break in it stays one.
 * - `{ image: { src, alt, width, url } }`: a picture, as wide as the card unless `width` (in pixels) is less. `src` is an absolute web address that still answers when the email is opened, days later. `alt` says what it shows, for a mail app that hides pictures; `''` for one that is only decoration. With `url`, a press on it opens that page.
 * - `{ quote: { text, by } }`: what someone else wrote, with their name under it. Links and domains in it are taken out, and it is cut at 500 characters, so nobody can send a link or a letter of their own from your domain.
 * - `{ code }`: a one-time code on a plate of its own, in large, spaced type.
 * - `{ button: { label, url } }`: one call to action; the URL is `https:`, `http:` or `mailto:`.
 * - `{ note }`: quiet small print under the action; a line break in it stays one.
 */
export type EmailBlock
  = | { kicker: string }
    | { heading: string }
    | { paragraph: string }
    | { image: { src: string, alt: string, width?: number, url?: string } }
    | { quote: { text: string, by?: string } }
    | { code: string }
    | { button: { label: string, url: string } }
    | { note: string }

/** What a list of blocks renders to: the body's markup, its plain text, and the first sentence a mailbox previews. */
export interface RenderedBlocks {
  html: string
  text: string
  /** The first paragraph, else the first quote, else the heading: never a code. Absent for blocks with none of them. */
  preheader?: string
}

const KINDS = ['kicker', 'heading', 'paragraph', 'image', 'quote', 'code', 'button', 'note'] as const
type Kind = typeof KINDS[number]
/** The blocks that are one text each. */
type TextKind = Exclude<Kind, 'image' | 'quote' | 'button'>

/** The room for a picture on the card: the layout's 560 pixels less its padding and border. */
const IMAGE_MAX = 510

/** A URL a button may open: a web page or a mailbox, never a script. */
const SAFE_URL = /^(?:https?:\/\/|mailto:)/i
/** An address a mail app can load a picture from. */
const WEB_URL = /^https?:\/\//i

function kindOf(block: unknown, index: number): Kind {
  const keys = block !== null && typeof block === 'object' ? Object.keys(block) : []
  const kind = keys[0] as Kind | undefined
  if (keys.length !== 1 || kind === undefined || !KINDS.includes(kind)) {
    throw new TypeError(`[nuxt-backend] email blocks[${index}] must have exactly one of ${KINDS.map(name => `\`${name}\``).join(', ')}, got ${JSON.stringify(block)}.`)
  }
  return kind
}

function textOf(block: unknown, kind: TextKind, index: number): string {
  const value = (block as Record<Kind, unknown>)[kind]
  if (typeof value !== 'string') throw new TypeError(`[nuxt-backend] email blocks[${index}].${kind} must be text, got ${JSON.stringify(value)}.`)
  return value
}

function buttonOf(block: unknown, index: number): { label: string, url: string } {
  const value = (block as { button: unknown }).button as { label?: unknown, url?: unknown } | null
  if (value === null || typeof value !== 'object' || typeof value.label !== 'string' || typeof value.url !== 'string') {
    throw new TypeError(`[nuxt-backend] email blocks[${index}].button must be { label, url }, both text.`)
  }
  if (!SAFE_URL.test(value.url.trim())) throw new TypeError(`[nuxt-backend] email blocks[${index}].button.url must start with https://, http:// or mailto:, got ${JSON.stringify(value.url)}.`)
  return { label: value.label, url: value.url.trim() }
}

function imageOf(block: unknown, index: number): { src: string, alt: string, width: number, url?: string } {
  const value = (block as { image: unknown }).image as { src?: unknown, alt?: unknown, width?: unknown, url?: unknown } | null
  if (value === null || typeof value !== 'object' || typeof value.src !== 'string' || typeof value.alt !== 'string') {
    throw new TypeError(`[nuxt-backend] email blocks[${index}].image must be { src, alt }, both text: say what the picture shows in \`alt\`, or '' for decoration.`)
  }
  const { src, alt, width, url } = value
  if (!WEB_URL.test(src.trim())) throw new TypeError(`[nuxt-backend] email blocks[${index}].image.src must start with https:// or http://, got ${JSON.stringify(src)}.`)
  if (width !== undefined && !(typeof width === 'number' && width >= 1)) throw new TypeError(`[nuxt-backend] email blocks[${index}].image.width must be a number of pixels, got ${JSON.stringify(width)}.`)
  if (url !== undefined && !(typeof url === 'string' && SAFE_URL.test(url.trim()))) throw new TypeError(`[nuxt-backend] email blocks[${index}].image.url must start with https://, http:// or mailto:, got ${JSON.stringify(url)}.`)
  return { src: src.trim(), alt, width: Math.min(Math.round(width ?? IMAGE_MAX), IMAGE_MAX), ...(url ? { url: url.trim() } : {}) }
}

function quoteOf(block: unknown, index: number): { text: string, by?: string } {
  const value = (block as { quote: unknown }).quote as { text?: unknown, by?: unknown } | null
  if (value === null || typeof value !== 'object' || typeof value.text !== 'string' || (value.by !== undefined && typeof value.by !== 'string')) {
    throw new TypeError(`[nuxt-backend] email blocks[${index}].quote must be { text, by }, both text.`)
  }
  return { text: quotedText(value.text), by: plainName(value.by, 40) }
}

/** Text as markup, a line break kept. */
const lines = (value: string) => escapeHtml(value).replace(/\r?\n/g, '<br>')

/**
 * Render blocks in a theme: the HTML of the card's body, the plain-text twin
 * and the preview text. Throws a `TypeError` for a block that is none of the
 * eight, a value that is not text, a button whose URL is not a web page or a
 * mailbox, or a picture with no web address or no `alt`.
 *
 * @internal
 */
export function renderBlocks(blocks: readonly EmailBlock[], theme: ResolvedEmailTheme): RenderedBlocks {
  const { colors, fonts } = theme
  const body = `font-family:${escapeHtml(fonts.body)}`
  const display = `font-family:${escapeHtml(fonts.heading)}`
  const markup: string[] = []
  const plain: string[] = []
  let heading: string | undefined
  let paragraph: string | undefined
  let quote: string | undefined

  blocks.forEach((block, index) => {
    const kind = kindOf(block, index)
    if (kind === 'button') {
      const { label, url } = buttonOf(block, index)
      markup.push(`<p style="margin:0 0 20px"><a class="nb-button" href="${escapeHtml(url)}" style="display:inline-block;padding:11px 20px;border-radius:8px;background:${colors.accent};color:${colors.accentText};${body};font-weight:600;text-decoration:none">${escapeHtml(label)}</a></p>`)
      plain.push(`${label}: ${url}`)
      return
    }
    if (kind === 'image') {
      const { src, alt, width, url } = imageOf(block, index)
      // The width twice: the attribute for the mail apps that read no `max-width`, the style for a phone.
      const picture = `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" width="${width}" style="display:block;width:100%;max-width:${width}px;height:auto;border:0;border-radius:8px;color:${colors.muted};font-size:14px">`
      markup.push(`<div class="nb-muted" style="margin:0 0 16px">${url ? `<a href="${escapeHtml(url)}" style="text-decoration:none">${picture}</a>` : picture}</div>`)
      const written = [alt, url].filter(Boolean).join(': ')
      if (written) plain.push(written)
      return
    }
    if (kind === 'quote') {
      const { text, by } = quoteOf(block, index)
      quote ??= text
      markup.push(`<blockquote class="nb-quote nb-ink" style="margin:0 0 16px;padding:0 0 0 14px;border-left:3px solid ${colors.rule};color:${colors.text};overflow-wrap:anywhere">${lines(text)}${by ? `<br><span class="nb-muted" style="font-size:14px;color:${colors.muted}">— ${escapeHtml(by)}</span>` : ''}</blockquote>`)
      plain.push(`${text.split('\n').map(line => `> ${line}`.trimEnd()).join('\n')}${by ? `\n— ${by}` : ''}`)
      return
    }
    const text = textOf(block, kind, index)
    plain.push(text)
    switch (kind) {
      case 'kicker':
        markup.push(`<p class="nb-accent" style="margin:0 0 8px;${display};font-size:12px;line-height:1.4;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:${colors.accent}">${escapeHtml(text)}</p>`)
        break
      case 'heading':
        heading ??= text
        markup.push(`<h1 class="nb-ink" style="margin:0 0 16px;${display};font-size:24px;line-height:1.25;font-weight:700;color:${colors.text}">${escapeHtml(text)}</h1>`)
        break
      case 'paragraph':
        paragraph ??= text
        markup.push(`<p class="nb-ink" style="margin:0 0 16px;color:${colors.text}">${lines(text)}</p>`)
        break
      case 'code':
        markup.push(`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px"><tr><td class="nb-plate" align="center" style="padding:14px 22px;border-radius:8px;background:${colors.accent};color:${colors.accentText};${display};font-size:32px;line-height:1.1;font-weight:700;letter-spacing:0.28em;text-indent:0.28em">${escapeHtml(text)}</td></tr></table>`)
        break
      case 'note':
        markup.push(`<p class="nb-muted" style="margin:0 0 16px;font-size:14px;color:${colors.muted};overflow-wrap:anywhere">${lines(text)}</p>`)
        break
    }
  })

  const preheader = paragraph ?? (quote || heading)
  return { html: markup.join(''), text: plain.join('\n\n'), ...(preheader ? { preheader } : {}) }
}
