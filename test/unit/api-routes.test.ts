import { v } from 'convex/values'
import { describe, expect, it } from 'vitest'
import { jsonSchema, notInJson } from '../../src/convex/keys/json-schema'
import { describeRoute, matchRoute, readInput, readRoutes } from '../../src/convex/keys/routes'
import { isSecret, newSecret, secretHint, secretPrefix } from '../../src/convex/keys/secret'
import { getBackendError } from '#hub/errors'

// The parts of the API that need no deployment: the secret of a key, the
// app's list of endpoints, and what a request's text reads as.

describe('the secret of a key', () => {
  it('says whose it is and where it works, and is never made twice', () => {
    const secret = newSecret('panels', true)
    expect(secret).toMatch(/^panels_live_[0-9A-Za-z]{49}$/)
    expect(newSecret('panels', false)).toMatch(/^panels_test_/)
    expect(newSecret('panels', true)).not.toBe(secret)
    expect(secretHint(secret)).toEqual({ start: secret.slice(0, 16), end: secret.slice(-4) })
  })

  it('is told from a mistyped one by its last characters', () => {
    const secret = newSecret('app', true)
    expect(isSecret(secret)).toBe(true)
    const at = 20
    const other = secret[at] === 'a' ? 'b' : 'a'
    for (const wrong of ['', 'app_live_', secret.slice(1), secret.slice(0, -1), `${secret}a`, secret.slice(0, at) + other + secret.slice(at + 1), secret.replace('live', 'prod')]) expect(isSecret(wrong), wrong).toBe(false)
  })

  it.each([
    [undefined, 'Panels', 'panels'],
    [undefined, 'My Comics & Co. 2', 'mycomicsco2'],
    [undefined, '24 Hours', 'hours'],
    [undefined, 'A very long name of an app', 'averylongnameofa'],
    [undefined, 'Комиксы', 'app'],
    [undefined, undefined, 'app'],
    ['pnl', 'Panels', 'pnl'],
  ])('starts with the prefix %j, or the app\'s name %j: %s', (prefix, name, expected) => {
    expect(secretPrefix(prefix, name)).toBe(expected)
  })

  it.each(['', 'Panels', '1app', 'my_app', 'a'.repeat(17)])('refuses the prefix %j', (prefix) => {
    expect(() => secretPrefix(prefix, 'Panels')).toThrow('`apiKeys.prefix` is a letter')
  })
})

describe('a validator as JSON Schema', () => {
  it('says what JSON would hold', () => {
    expect(jsonSchema(v.object({
      id: v.id('strips'),
      title: v.optional(v.string()),
      state: v.union(v.literal('draft'), v.literal('live')),
      end: v.union(v.number(), v.null()),
      kind: v.union(v.literal('a'), v.literal('b'), v.null()),
      tags: v.array(v.string()),
      counts: v.record(v.string(), v.number()),
      done: v.boolean(),
      size: v.literal(3),
      more: v.any(),
    }))).toEqual({
      type: 'object',
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        state: { type: 'string', enum: ['draft', 'live'] },
        end: { anyOf: [{ type: 'number' }, { type: 'null' }] },
        kind: { anyOf: [{ type: 'string', enum: ['a', 'b'] }, { type: 'null' }] },
        tags: { type: 'array', items: { type: 'string' } },
        counts: { type: 'object', additionalProperties: { type: 'number' } },
        done: { type: 'boolean' },
        size: { type: 'number', const: 3 },
        more: {},
      },
      required: ['id', 'state', 'end', 'kind', 'tags', 'counts', 'done', 'size', 'more'],
      additionalProperties: false,
    })
  })

  it('names what JSON can\'t carry, however deep', () => {
    expect(notInJson(v.object({ list: v.array(v.union(v.null(), v.record(v.string(), v.int64()))) }))).toBe('bigint')
    expect(notInJson(v.object({ file: v.optional(v.bytes()) }))).toBe('bytes')
    expect(notInJson(v.object({ title: v.string(), any: v.any() }))).toBeUndefined()
  })
})

const read = (more: Record<string, unknown> = {}) => ({ kind: 'query', permission: 'strips:read', summary: 'Reads', args: {}, returns: v.null(), handler: () => null, ...more })
const write = (more: Record<string, unknown> = {}) => read({ kind: 'mutation', summary: 'Writes', ...more })
const list = (endpoints: Record<string, unknown>) => readRoutes(endpoints as never)
const id = { id: v.id('strips') }

describe('the list of endpoints', () => {
  it.each([
    ['get /strips', read(), 'is a method and a path'],
    ['GET strips', read(), 'is a method and a path'],
    ['HEAD /strips', read(), 'is a method and a path'],
    ['GET /openapi.json', read(), 'is where the description of the API is served'],
    ['GET /Strips', read(), 'has the part "Strips"'],
    ['GET /strips/', read(), 'has the part ""'],
    ['GET /strips/:id', read({ args: id }), 'has the part ":id"'],
    ['GET /strips', write(), 'takes a key.query'],
    ['POST /strips', read(), 'takes a key.mutation'],
    ['GET /strips', undefined, 'takes a key.query'],
    ['GET /strips', read({ summary: ' ' }), 'needs a summary'],
    ['GET /strips', read({ summary: 'x'.repeat(121) }), 'needs a summary'],
    ['GET /strips/{id}', read(), 'has {id} in its path'],
    ['GET /strips/{id}', read({ args: { id: v.optional(v.string()) } }), 'has {id} in its path'],
    ['GET /strips/{id}', read({ args: { id: v.array(v.string()) } }), 'has {id} in its path'],
    ['GET /strips/{id}/pages/{id}', read({ args: id }), 'has the same argument in its path twice'],
    ['GET /strips', read({ fields: { limit: 'How many' } }), 'describes "limit"'],
    ['GET /strips', read({ args: { filter: v.object({ title: v.string() }) } }), 'takes `filter`, which a query string can\'t carry'],
    ['POST /strips', write({ args: { count: v.int64() } }), 'takes or returns bigint'],
    ['POST /strips', write({ returns: v.array(v.bytes()) }), 'takes or returns bytes'],
  ])('refuses %s, saying why', (name, endpoint, why) => {
    expect(() => list({ [name]: endpoint })).toThrow(why)
    expect(() => list({ [name]: endpoint })).toThrow(`defineApi: ${JSON.stringify(name)}`)
  })

  it('refuses two that answer the same requests', () => {
    expect(() => list({ 'GET /strips/{id}': read({ args: id }), 'GET /strips/{slug}': read({ args: { slug: v.string() } }) })).toThrow('answer the same requests')
    expect(list({ 'GET /strips/{id}': read({ args: id }), 'DELETE /strips/{id}': write({ args: id }) })).toHaveLength(2)
  })

  it('matches a request to the closest one', () => {
    // Whatever order they are written in, one of another length between the two that match included.
    const routes = list({ 'GET /strips/{id}': read({ args: id }), 'GET /strips': read(), 'GET /strips/latest': read(), 'POST /strips/{id}/pages': write({ args: id }) })
    const match = (method: string, path: string) => {
      const found = matchRoute(routes, method, path)
      return found && [found.route.name, found.params]
    }
    expect(match('GET', '/strips/latest')).toEqual(['GET /strips/latest', {}])
    expect(match('GET', '/strips/a%20b')).toEqual(['GET /strips/{id}', { id: 'a b' }])
    expect(match('GET', '/strips/')).toEqual(['GET /strips', {}])
    expect(match('POST', '/strips/a/pages')).toEqual(['POST /strips/{id}/pages', { id: 'a' }])
    for (const [method, path] of [['POST', '/strips'], ['GET', '/'], ['GET', '/strips/a/b'], ['GET', '//a'], ['POST', '/strips//pages']] as const) expect(match(method, path), `${method} ${path}`).toBeNull()
    expect(() => match('GET', '/strips/%E0%A4%A')).toThrow('not readable')
  })

  it('refuses a tool whose name is longer than a model takes', () => {
    const deep = `GET /${'chapters-of-a-very-long-story/'.repeat(3)}latest` as const
    expect(() => list({ [deep]: read({ tool: true }) })).toThrow('at most 64 characters')
    expect(list({ [deep]: read() })).toHaveLength(1)
  })

  it('describes itself, for whoever calls it', () => {
    const [route] = list({ 'POST /strips/{id}': write({ args: { ...id, title: v.string() }, fields: { title: 'At most 80 characters.' }, description: 'Costs one credit.', feature: 'api', tool: true }) })
    expect(describeRoute(route!)).toEqual({
      name: 'POST /strips/{id}', method: 'POST', path: '/strips/{id}', summary: 'Writes', description: 'Costs one credit.', permission: 'strips:read', write: true, feature: 'api', tool: true,
      input: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string', description: 'At most 80 characters.' } }, required: ['id', 'title'], additionalProperties: false },
      output: { type: 'null' },
    })
  })
})

describe('what a request says', () => {
  const [route] = list({ 'POST /strips/{page}': write({ args: { page: v.number(), draft: v.optional(v.boolean()), tags: v.optional(v.array(v.string())), sizes: v.optional(v.array(v.number())), sort: v.optional(v.union(v.literal('new'), v.literal(1))), title: v.optional(v.string()) } }) })
  const input = (query: string, body?: string, page = '2') => readInput(route!, { page }, [...new URLSearchParams(query)], body)
  const refusal = (run: () => unknown) => {
    try {
      run()
    }
    catch (error) {
      return getBackendError(error)?.data
    }
    return 'nothing refused it'
  }

  it('reads as what the endpoint declares', () => {
    expect(input('draft=true&tags=a&tags=b&sizes=1&sort=new&title=7')).toEqual({ page: 2, draft: true, tags: ['a', 'b'], sizes: [1], sort: 'new', title: '7' })
    expect(input('sort=1', '{"title":"Moon","tags":[]}')).toEqual({ page: 2, sort: 1, title: 'Moon', tags: [] })
    expect(input('', '  ')).toEqual({ page: 2 })
  })

  it('stays text when it reads as nothing the endpoint takes, for the check to refuse', () => {
    expect(input('draft=yes&sort=old&other=1', undefined, '0x10')).toEqual({ page: '0x10', draft: 'yes', sort: 'old', other: '1' })
    for (const text of ['', ' 1', '1_000', 'Infinity', 'NaN', '01']) expect(input('', undefined, text).page).toBe(text)
  })

  it('names one thing once, wherever it stands', () => {
    expect(refusal(() => input('title=a&title=b'))).toMatchObject({ field: 'title', reason: 'repeated', message: '`title` is given more than once.' })
    expect(refusal(() => input('title=a', '{"title":"b"}'))).toMatchObject({ field: 'title', reason: 'repeated', message: '`title` is given more than once.' })
    expect(refusal(() => input('page=3'))).toMatchObject({ field: 'page', reason: 'repeated' })
  })

  it.each(['{', '[]', '"a"', 'null', '1'])('refuses the body %s', (body) => {
    expect(refusal(() => input('', body))).toEqual({ field: 'body', message: expect.stringMatching(/^The body is not (?:JSON|a JSON object)\.$/) })
  })
})
