/**
 * A JSON Schema validator for the keywords the package's published schemas
 * use (`type`, `const`, `enum`, `pattern`, `required`, `properties`,
 * `additionalProperties: false`, `items`, `anyOf`, `$ref` into `$defs`):
 * enough to hold a command's output to its schema, with no dependency. A
 * keyword it does not know fails, so a schema cannot outgrow it unnoticed.
 */
type Schema = Record<string, unknown>

const KNOWN = new Set(['$schema', '$id', 'title', 'description', 'type', 'const', 'enum', 'pattern', 'required', 'properties', 'additionalProperties', 'items', 'anyOf', '$ref', '$defs'])

function typeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value
}

/** Every way `value` breaks `schema`, each as `path: reason`; none when it validates. */
export function schemaErrors(root: Schema, value: unknown, schema: Schema = root, path = '$'): string[] {
  const unknown = Object.keys(schema).filter(keyword => !KNOWN.has(keyword))
  if (unknown.length) return [`${path}: the validator does not know ${unknown.join(', ')}`]
  if (typeof schema.$ref === 'string') {
    const name = schema.$ref.replace('#/$defs/', '')
    return schemaErrors(root, value, (root.$defs as Record<string, Schema>)[name]!, path)
  }
  const errors: string[] = []
  if (schema.type !== undefined) {
    const types = [schema.type].flat() as string[]
    const actual = typeOf(value)
    if (!types.includes(actual) && !(actual === 'integer' && types.includes('number'))) return [`${path}: is ${actual}, not ${types.join(' or ')}`]
  }
  if ('const' in schema && value !== schema.const) errors.push(`${path}: is not ${JSON.stringify(schema.const)}`)
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) errors.push(`${path}: ${JSON.stringify(value)} is not one of ${schema.enum.map(item => JSON.stringify(item)).join(', ')}`)
  if (typeof schema.pattern === 'string' && typeof value === 'string' && !new RegExp(schema.pattern, 'u').test(value)) errors.push(`${path}: does not match ${schema.pattern}`)
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some(option => schemaErrors(root, value, option as Schema, path).length === 0)) errors.push(`${path}: matches none of anyOf`)
  if (Array.isArray(value) && schema.items) value.forEach((item, index) => errors.push(...schemaErrors(root, item, schema.items as Schema, `${path}[${index}]`)))
  if (typeOf(value) === 'object') {
    const record = value as Record<string, unknown>
    const properties = (schema.properties ?? {}) as Record<string, Schema>
    for (const name of (schema.required ?? []) as string[]) if (!(name in record)) errors.push(`${path}: lacks ${name}`)
    for (const [name, item] of Object.entries(record)) {
      if (properties[name]) errors.push(...schemaErrors(root, item, properties[name], `${path}.${name}`))
      else if (schema.additionalProperties === false) errors.push(`${path}: has ${name}, which the schema does not admit`)
    }
  }
  return errors
}
