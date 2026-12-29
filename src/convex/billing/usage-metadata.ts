/** The billing provider's limits on a usage event's metadata: 50 keys, each of 40 characters at most, and string values of 500. */
const EVENT_METADATA = { keys: 50, keyLength: 40, valueLength: 500 }

/**
 * A metadata key both a usage event and the backend's records take: 1 to
 * 40 printable ASCII characters, the first neither `_` (the provider's own
 * keys) nor `$`.
 */
const METADATA_KEY = /^[\x20-\x23\x25-\x5E\x60-\x7E][\x20-\x7E]{0,39}$/

/** The key a spend leaves for the meter's own amount. */
const METER_KEY = { keys: 1, names: 'the meter adds its amount' }

/**
 * A spend's metadata, checked against what a usage event takes: past the
 * provider's limits it would refuse the event on every try, so it throws
 * here, naming the call (`caller`) that brought it. `added` is what joins
 * the caller's own keys.
 */
export function usageMetadata<Value extends string | number | boolean>(metadata: Record<string, Value> | undefined, caller: string, added = METER_KEY): Record<string, Value> {
  const entries = Object.entries(metadata ?? {}).filter(([, value]) => value !== undefined)
  const most = EVENT_METADATA.keys - added.keys
  if (entries.length > most) {
    throw new TypeError(`[nuxt-backend] ${caller}: \`metadata\` has ${entries.length} keys, over the ${most} of your own a usage event takes: the billing provider takes ${EVENT_METADATA.keys}, and ${added.names}.`)
  }
  for (const [key, value] of entries) {
    if (!METADATA_KEY.test(key)) {
      throw new TypeError(`[nuxt-backend] ${caller}: \`metadata\` key ${JSON.stringify(key)} is no key a usage event takes: 1 to ${EVENT_METADATA.keyLength} ASCII characters, not starting with \`_\` (the billing provider's own keys, such as \`_cost\` and \`_llm\`) or \`$\`.`)
    }
    if (typeof value !== 'boolean' && typeof value !== 'string' && !Number.isFinite(value)) {
      throw new TypeError(`[nuxt-backend] ${caller}: \`metadata.${key}\` is no value a usage event takes: a text, a finite number or a boolean.`)
    }
    const length = typeof value === 'string' ? [...value].length : 0
    if (length > EVENT_METADATA.valueLength) {
      throw new TypeError(`[nuxt-backend] ${caller}: \`metadata.${key}\` is ${length} characters, over the ${EVENT_METADATA.valueLength} a usage event takes.`)
    }
  }
  return Object.fromEntries(entries) as Record<string, Value>
}
