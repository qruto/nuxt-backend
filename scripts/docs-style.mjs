#!/usr/bin/env node
/**
 * The docs' house style, applied: sentence case on every page title, every
 * `.navigation.yml` title, and every h1–h3 heading of the hand-written docs.
 * The first word keeps its capital; a later word loses it unless it is a
 * proper noun or a name of its own (PROPER_NOUNS), an acronym, mixed case
 * (DevTools, OAuth), code, or a quoted string (an error message or a log line,
 * quoted as it reads). Fenced code is never touched.
 *
 * `pnpm docs:style` rewrites the files, and lists the prose and the samples
 * that are too long to read in one go (LIMITS), which only a writer can fix.
 * test/docs/page-contract.test.ts fails while either has work left.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Names that keep their capitals wherever they stand. Multi-word names are
 * matched whole, before single words.
 */
export const PROPER_NOUNS = [
  'Better Auth', 'Claude Code', 'Claude Desktop', 'VS Code', 'Convex', 'Nuxt', 'Nitro', 'Vue', 'Vite',
  'Polar', 'Resend', 'Vercel', 'Netlify', 'Cloudflare', 'Docus', 'Markdown', 'TypeScript', 'JavaScript',
  'Node', 'Bun', 'Deno', 'GitHub', 'Google', 'Stripe', 'Turnstile', 'Chrome', 'Safari', 'Firefox', 'Windows', 'macOS',
  'Linux', 'Docker', 'Claude', 'Cursor', 'Dodo', 'Creem', 'Inspector', 'Tailwind', 'ESLint', 'Vitest', 'Playwright',
  'Content Security Policy', 'Cyber Resilience Act', 'Sentry', 'Canada', 'California',
]

/** Pages written by a generator: their headings come from elsewhere. */
const GENERATED = [/\/10\.reference\/10\.api\//, /\/07\.operate\/9\.releases\/[12]\.(?:changelog|stability)\.md$/]

/** What a reader takes in at once: words in a sentence, sentences in a paragraph, lines in a code sample. */
export const LIMITS = { sentence: 30, paragraph: 5, sample: 35 }

/** Words that say how a reader should feel about a step, or that add nothing. Quoted, they are someone else's. */
const FILLER = /\b(?:easy|easily|simple|simply|quick|quickly|very|just|really|the user)\b/gi

/** Pages whose prose is the code's own: the label defaults, and what `doctor` prints. The release notes keep their words. */
const QUOTED = [/\/05\.configuration\/5\.labels\.md$/, /\/10\.reference\/[^/]+\/1\.diagnostics\.md$/, /\/07\.operate\/9\.releases\//]

/** Sentence case for one line of title text. */
export function sentenceCase(text) {
  // Code spans and links' URLs are never words to recase.
  const kept = []
  const keep = (value) => {
    kept.push(value)
    return `\u0000${kept.length - 1}\u0000`
  }
  let out = text.replace(/`[^`]*`/g, keep).replace(/\]\([^)]*\)/g, keep).replace(/"[^"]*"|“[^”]*”/g, keep)
  for (const noun of [...PROPER_NOUNS].sort((a, b) => b.length - a.length)) {
    // fallow-ignore-next-line security-sinks -- the pattern is a PROPER_NOUNS entry from this file, regex-escaped; no input reaches it; verified 2026-10-14
    out = out.replace(new RegExp(`\\b${noun.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), keep)
  }
  let first = true
  out = out.replace(/[A-Z][\w'’-]*/gi, (word) => {
    const lower = (part, index) => (index > 0 || !first) && /^[A-Z][a-z’']*$/.test(part) ? part.toLowerCase() : part
    const recased = word.split('-').map(lower).join('-')
    first = false
    return recased
  })
  // A word protected as a proper noun can still be the first word; nothing
  // else needs restoring. A kept quote can hold a kept code span, so restore
  // until no placeholder is left.
  while (/\0\d+\0/.test(out)) out = out.replace(/\0(\d+)\0/g, (_match, index) => kept[Number(index)])
  return out
}

/** A `title:` line with its value recased, quotes kept; any other line unchanged. */
function recaseTitle(line) {
  if (!line.startsWith('title:')) return line
  const value = line.slice('title:'.length).trim()
  const quote = value[0] === '"' || value[0] === '\'' ? value[0] : ''
  const inner = quote && value.length > 1 && value.endsWith(quote) ? value.slice(1, -1) : value
  return `title: ${quote}${sentenceCase(inner)}${quote}`
}

/** The file's text in house style. */
export function styled(file, text) {
  if (file.endsWith('.navigation.yml')) return text.split('\n').map(recaseTitle).join('\n')
  let fenced = false
  let inFrontmatter = false
  return text.split('\n').map((line, index) => {
    if (index === 0 && line === '---') {
      inFrontmatter = true
      return line
    }
    if (inFrontmatter) {
      if (line === '---') inFrontmatter = false
      return recaseTitle(line)
    }
    if (line.trimStart().startsWith('```') || line.trimStart().startsWith('~~~')) fenced = !fenced
    if (fenced) return line
    const level = line.match(/^#{1,3} /)?.[0]
    return level ? `${level}${sentenceCase(line.slice(level.length))}` : line
  }).join('\n')
}

/** What is too long, or filler, in one line of prose: a paragraph, or a list item. */
function proseFindings(line) {
  if (/^\s*(?:[|#<]|::|[a-z-]+: )/.test(line)) return []
  const text = line.replace(/`[^`]*`/g, 'x').replace(/\]\([^)]*\)/g, ']').replace(/\*\*/g, '')
  const item = /^\s*(?:[-*]|\d+\.)\s+/.exec(text)?.[0] ?? ''
  const sentences = text.slice(item.length).split(/(?<=[.!?:])\s+(?=[A-Z`x[*])/)
  return [
    ...sentences.map(sentence => sentence.split(/\s+/).length).filter(words => words > LIMITS.sentence).map(words => `a sentence of ${words} words`),
    ...!item && sentences.length > LIMITS.paragraph ? [`a paragraph of ${sentences.length} sentences`] : [],
    ...(text.replace(/"[^"]*"/g, '').match(FILLER) ?? []).map(word => `"${word}"`),
  ]
}

/** What is wrong with a code sample of so many lines; `Infinity` for a fence that never closes. */
function sampleFindings(length) {
  if (length === Infinity) return ['a sample that never closes']
  return length > LIMITS.sample ? [`a sample of ${length} lines`] : []
}

/** The hand-written lines of a page with their numbers, a code sample as one line and its `length`. */
function* handWritten(lines) {
  let generated = false
  for (let index = lines.indexOf('---', 1) + 1; index < lines.length; index++) {
    const line = lines[index]
    const at = index + 1
    if (line.startsWith('<!-- generated:')) generated = true
    if (line.startsWith('<!-- /generated:')) generated = false
    const fence = /^\s*(`{3,})/.exec(line)?.[1]
    if (fence) {
      const close = lines.slice(at).findIndex(each => /^\s*`+\s*$/.test(each) && each.trim().length >= fence.length)
      index = close === -1 ? Infinity : at + close
    }
    if (!generated) yield { at, line, length: fence && index - at }
  }
}

/**
 * What a hand-written page asks its reader to take in at once: sentences,
 * paragraphs and samples over LIMITS, and filler words, as `<line>: <what>`.
 * A paragraph is one line, as everywhere in the docs. Tables, headings,
 * components and generated regions are left alone.
 */
export function wordy(file, text) {
  if (!file.endsWith('.md') || QUOTED.some(pattern => pattern.test(`/${file}`))) return []
  return [...handWritten(text.split('\n'))].flatMap(({ at, line, length }) => {
    const found = length === undefined ? proseFindings(line) : sampleFindings(length)
    return found.map(what => `${at}: ${what}`)
  })
}

/**
 * Every hand-written docs file the style applies to: tracked or new (not
 * ignored), and still on disk, so a page added or moved and not yet
 * committed is styled and checked too.
 */
export function styledFiles() {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'website/content/docs'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(file => (file.endsWith('.md') || file.endsWith('.navigation.yml')) && !GENERATED.some(pattern => pattern.test(`/${file}`)))
    .filter((file, index, files) => files.indexOf(file) === index && existsSync(join(root, file)))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let changed = 0
  for (const file of styledFiles()) {
    const path = join(root, file)
    const text = readFileSync(path, 'utf8')
    const next = styled(file, text)
    if (next !== text) {
      writeFileSync(path, next)
      changed++
    }
    for (const what of wordy(file, next)) console.log(`${file}:${what}`)
  }
  console.log(`docs-style: ${changed} file(s) restyled`)
}
