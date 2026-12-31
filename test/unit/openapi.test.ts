import { v } from 'convex/values'
import { describe, expect, it } from 'vitest'
import { openApiDocument } from '../../src/convex/keys/openapi'
import { type ApiEndpoints, describeRoute, readRoutes } from '../../src/convex/keys/routes'

// The API's description, as a client generator reads it.

const read = (more: object = {}) => ({ kind: 'query', permission: 'strips:read', summary: 'Reads', args: {}, returns: v.array(v.string()), handler: () => [], ...more })
const write = (more: object = {}) => ({ kind: 'mutation', permission: 'strips:write', summary: 'Writes', args: {}, returns: v.null(), handler: () => null, ...more })
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- read as a generator reads it: JSON of any shape
const document = (endpoints: Record<string, unknown>): any =>
  openApiDocument(readRoutes(endpoints as ApiEndpoints).map(describeRoute), { title: 'Panels API', version: 'v1', origin: 'https://app.example.com' })

describe('the description of the API', () => {
  it('says where the API is, what it is called and how to sign in', () => {
    const { openapi, info, servers, security, components } = document({ 'GET /strips': read() })
    expect(openapi).toBe('3.1.1')
    expect(info).toMatchObject({ title: 'Panels API', version: 'v1' })
    expect(servers).toEqual([{ url: 'https://app.example.com/api/v1' }])
    expect(security).toEqual([{ apiKey: [] }])
    expect(components.securitySchemes.apiKey).toMatchObject({ type: 'http', scheme: 'bearer' })
    expect(components.schemas.Problem.properties.code.examples).toContain('rate_limited')
  })

  it('puts what a read takes in its path and its query', () => {
    const { get } = document({ 'GET /strips/{id}/pages': read({ args: { id: v.id('strips'), limit: v.optional(v.number()) }, fields: { limit: 'At most 100.' }, description: 'The newest first.', feature: 'api' }) }).paths['/strips/{id}/pages']
    expect(get).toMatchObject({ 'operationId': 'getStripsByIdPages', 'summary': 'Reads', 'tags': ['strips'], 'x-permission': 'strips:read' })
    expect(get.description).toBe('The newest first.\n\nThe key needs the permission `strips:read`. The workspace\'s plan needs the feature `api`.')
    expect(get.parameters).toEqual([
      { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
      { name: 'limit', in: 'query', required: false, description: 'At most 100.', schema: { type: 'number' } },
    ])
    expect(get.requestBody).toBeUndefined()
    expect(get.responses[200].content['application/json'].schema).toEqual({ type: 'array', items: { type: 'string' } })
    expect(Object.keys(get.responses)).toEqual(['200', '401', '429', 'default'])
  })

  it('puts what a write takes in its body, and names the Idempotency-Key', () => {
    const { patch, delete: remove } = document({
      'PATCH /strips/{id}': write({ args: { id: v.id('strips'), title: v.optional(v.string()) } }),
      'DELETE /strips/{id}': write({ args: { id: v.id('strips') } }),
    }).paths['/strips/{id}']
    expect(patch.parameters).toEqual([{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { $ref: '#/components/parameters/IdempotencyKey' }])
    expect(patch.requestBody).toEqual({ required: false, content: { 'application/json': { schema: { type: 'object', properties: { title: { type: 'string' } }, required: [], additionalProperties: false } } } })
    expect(remove.requestBody).toBeUndefined()
    expect(remove.responses[200]).toBeUndefined()
    expect(remove.responses[204]).toBeDefined()
  })

  it('says 204 for an answer that can be nothing, beside what it is otherwise', () => {
    const { paths } = document({ 'GET /last': read({ returns: v.union(v.object({ id: v.string() }), v.null()) }), 'GET /either': read({ returns: v.union(v.string(), v.object({}), v.null()) }) })
    expect(paths['/last'].get.responses[200].content['application/json'].schema).toMatchObject({ type: 'object', required: ['id'] })
    expect(paths['/last'].get.responses[204]).toBeDefined()
    expect(paths['/either'].get.responses[200].content['application/json'].schema.anyOf).toHaveLength(2)
  })

  it('names every endpoint once, and lists the same ones the same way', () => {
    const endpoints = { 'GET /b-c': read(), 'GET /b/c': read(), 'GET /a': read() }
    const { paths } = document(endpoints)
    expect(Object.keys(paths)).toEqual(['/a', '/b-c', '/b/c'])
    expect([paths['/b-c'].get.operationId, paths['/b/c'].get.operationId].sort()).toEqual(['getBC', 'getBC2'])
  })
})
