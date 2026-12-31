import type { GenericValidator, ValidatorJSON } from 'convex/values'

// A Convex validator as JSON Schema: what the API's description, and an
// assistant that calls it, read of an endpoint's input and answer.

/** A JSON Schema, of the few keywords a validator needs. */
export interface JsonSchema {
  type?: 'string' | 'number' | 'boolean' | 'null' | 'array' | 'object'
  const?: string | number | boolean
  enum?: Array<string | number | boolean>
  anyOf?: JsonSchema[]
  items?: JsonSchema
  properties?: Record<string, JsonSchema>
  required?: string[]
  additionalProperties?: false | JsonSchema
  description?: string
}

/** What a validator admits that JSON can't carry, or nothing. */
export function notInJson(validator: GenericValidator): string | undefined {
  return findKind((validator as unknown as { json: ValidatorJSON }).json, ['bigint', 'bytes', 'commitTs', 'function'])
}

/** The first of `kinds` a validator holds, however deep. */
function findKind(json: ValidatorJSON, kinds: readonly string[]): string | undefined {
  if (kinds.includes(json.type)) return json.type
  return partsOf(json).map(part => findKind(part, kinds)).find(Boolean)
}

/** The validators inside a validator. */
function partsOf(json: ValidatorJSON): ValidatorJSON[] {
  switch (json.type) {
    case 'array': return [json.value]
    case 'record': return [json.values.fieldType]
    case 'union': return json.value
    case 'object': return Object.values(json.value).map(field => field.fieldType)
    default: return []
  }
}

/** A union: its literals as one `enum`, the rest as they are. */
function unionSchema(members: JsonSchema[]): JsonSchema {
  const literals = members.flatMap(member => member.const === undefined ? [] : [member.const])
  const rest = members.filter(member => member.const === undefined)
  if (literals.length < 2) return { anyOf: members }
  const type = typeof literals[0]
  const choice: JsonSchema = { ...(literals.every(literal => typeof literal === type) ? { type: type as 'string' | 'number' | 'boolean' } : {}), enum: literals }
  return rest.length > 0 ? { anyOf: [choice, ...rest] } : choice
}

function schemaOf(json: ValidatorJSON): JsonSchema {
  switch (json.type) {
    case 'null': return { type: 'null' }
    case 'number': return { type: 'number' }
    case 'boolean': return { type: 'boolean' }
    // An id is text to whoever is outside: which table it is from says nothing to them.
    case 'string': case 'id': return { type: 'string' }
    case 'literal': return { type: typeof json.value as 'string' | 'number' | 'boolean', const: json.value as string | number | boolean }
    case 'array': return { type: 'array', items: schemaOf(json.value) }
    case 'record': return { type: 'object', additionalProperties: schemaOf(json.values.fieldType) }
    case 'union': return unionSchema(json.value.map(schemaOf))
    case 'object': return {
      type: 'object',
      properties: Object.fromEntries(Object.entries(json.value).map(([name, field]) => [name, schemaOf(field.fieldType)])),
      required: Object.entries(json.value).filter(([, field]) => !field.optional).map(([name]) => name),
      additionalProperties: false,
    }
    default: return {}
  }
}

/** A validator as JSON Schema. */
export function jsonSchema(validator: GenericValidator): JsonSchema {
  return schemaOf((validator as unknown as { json: ValidatorJSON }).json)
}
