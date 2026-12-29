// A city's name as an email may show it. The name comes from a request's
// geolocation header, so it is read by its shape: whatever sent it, no
// domain and no sentence passes for a city.

/** The longest city name taken. */
const MAX_LENGTH = 40

/**
 * One name of a city: capitalized (`Lisbon`, `McAllen`, `d'Ascq`), an
 * abbreviation of at most three letters with its dot (`St.`), or initials
 * (`D.C.`). A dot never stands before a word, so none can make a domain.
 */
const NAME = String.raw`(?:(?:\p{L}['’])?\p{Lu}[\p{L}\p{M}'’]*|\p{Lu}\p{L}{1,2}\.|(?:\p{Lu}\.)+)`

/** Up to five names, with at most two short words between two of them (`Rio de Janeiro`, `Stoke-on-Trent`), and the Dutch article (`'s-Hertogenbosch`). */
const CITY = new RegExp(String.raw`^(?:['’][st][ -])?${NAME}(?:[ -](?:\p{Ll}{1,4}[ -]){0,2}${NAME}){0,4}$`, 'u')

/** The city `value` names, or `undefined` when it is not shaped like one. */
export function cityName(value: string | null | undefined): string | undefined {
  const city = value?.trim()
  return city && city.length <= MAX_LENGTH && CITY.test(city) ? city : undefined
}
