// Text people wrote, quoted in a prompt between tags of the package's own:
// the model is told that what stands between them is material to read, so the
// text itself must never close them.

/** The text with no opening or closing tag of these names: each one's `<` reads `&lt;`. */
export function withoutTags(text: string, ...names: string[]): string {
  return text.replace(new RegExp(`<(?=[\\s/]*(?:${names.join('|')})\\b)`, 'gi'), '&lt;')
}

/** Text between the lines `<name>` and `</name>`, holding no such tag of its own. */
export function quoted(name: string, text: string): string {
  return `<${name}>\n${withoutTags(text, name)}\n</${name}>`
}
