export const VERSIONS_ROUTE = '/__versions'

/** What has more than one version; the first of each is the site as it ships. */
export const CHOICES = [
  { id: 'logo', label: 'Logo', versions: ['pixel', 'rack', 'lamps'] },
  { id: 'search', label: 'Search', versions: ['screen', 'field'] },
  { id: 'glass', label: 'Light glass', versions: ['day', 'dark'] },
  { id: 'titles', label: 'Titles', versions: ['raised', 'deep', 'flat'] },
] as const

export type Picks = Record<string, string>

/** One known version for every choice, whatever `value` holds. */
export function cleanPicks(value: unknown): Picks {
  const from = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  return Object.fromEntries(CHOICES.map(({ id, versions }) => [id, versions.find(version => version === from[id]) ?? versions[0]]))
}

/** `logo.rack,glass.dark`: the picks in an address or a cookie. */
export const formatPicks = (picks: Picks) => CHOICES.map(({ id }) => `${id}.${picks[id]}`).join(',')
export const parsePicks = (text: string) => cleanPicks(Object.fromEntries(text.split(',').map(part => part.split('.'))))
