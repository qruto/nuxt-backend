/// <reference types="vite/client" />

import { beforeEach, describe, expect, test } from 'vitest'
import { convexTest } from 'convex-test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api } from '#hub/component-api'

// Whose a workspace slug is, on the backend component itself: the slug is
// the workspace's mail address, so none is ever handed to another one.

let t: ReturnType<typeof convexTest>

beforeEach(() => {
  t = convexTest(schema, component.modules)
})

const workspace = async (slug: string) =>
  (await t.mutation(api.adapter.create, { input: { model: 'organization', data: { name: slug, slug, createdAt: Date.now() } } }) as { _id: string })._id

/** A workspace as 0.7 stored one: the slug as it was sent. */
const legacy = (slug: string) => t.run(ctx => ctx.db.insert('organization', { name: slug, slug, createdAt: 0 })) as Promise<string>

const byId = (id: string) => [{ field: '_id', value: id }]
const rename = (id: string, slug: string) => t.mutation(api.adapter.updateOne, { input: { model: 'organization', where: byId(id), update: { slug } } })
const remove = (id: string) => t.mutation(api.adapter.deleteOne, { input: { model: 'organization', where: byId(id) } })
const accept = (slug: string, workspaceId?: string) => t.query(api.slugs.accept, { slug, workspaceId })
const mailTo = async (slug: string) => (await t.query(api.slugs.resolve, { slug }))?.workspaceId ?? null

const taken = { data: expect.objectContaining({ code: 'invalid_input', field: 'slug' }) }

describe('a workspace slug', () => {
  test('is stored in one form, and nothing left of it is refused', async () => {
    expect(await accept('  Acme & Co. ')).toBe('acme-co')
    expect(await accept('acme')).toBe('acme')
    expect(await accept('Мастерская')).toBeNull()
  })

  test('is refused while another workspace has it, in any spelling', async () => {
    const acme = await workspace('acme')
    expect(await accept('ACME')).toBeNull()
    expect(await accept('acme', acme)).toBe('acme')
    await expect(workspace('acme')).rejects.toMatchObject(taken)
  })

  test('stays its workspace\'s once it changed, with the mail that still comes to it', async () => {
    const acme = await workspace('acme')
    await rename(acme, 'studio')
    expect(await accept('acme')).toBeNull()
    await expect(workspace('acme')).rejects.toMatchObject(taken)
    const other = await workspace('other')
    await expect(rename(other, 'acme')).rejects.toMatchObject(taken)
    expect([await mailTo('acme'), await mailTo('studio')]).toEqual([acme, acme])
    expect(await t.query(api.slugs.resolve, { slug: 'acme' })).toEqual({ workspaceId: acme, slug: 'studio' })
    // Its own again.
    expect(await accept('acme', acme)).toBe('acme')
    await rename(acme, 'acme')
    expect(await mailTo('studio')).toBe(acme)
  })

  test('goes to nobody once its workspace is deleted, and neither does one it had before', async () => {
    const acme = await workspace('acme')
    await rename(acme, 'studio')
    await remove(acme)
    for (const slug of ['acme', 'studio']) {
      expect(await accept(slug), slug).toBeNull()
      expect(await mailTo(slug), slug).toBeNull()
      await expect(workspace(slug), slug).rejects.toMatchObject(taken)
    }
  })

  test('of a personal workspace is its account\'s alone: nobody can ask for it, and a sign-in makes it again', async () => {
    const ada = await t.run(ctx => ctx.db.insert('user', { name: 'Ada', email: 'ada@example.com', emailVerified: true, createdAt: 0, updatedAt: 0 })) as string
    const slug = `personal-${ada.toLowerCase()}`
    await remove(await workspace(slug))
    expect(await t.run(ctx => ctx.db.query('workspaceSlugs').collect())).toEqual([])
    expect(await workspace(slug)).toBeTruthy()
    // A name that only starts like one is anybody's.
    expect(await accept('Personal finance')).toBe('personal-finance')
  })

  test('0.7 stored with capitals stays as it is while its workspace saves it unchanged', async () => {
    const acme = await legacy('Acme')
    expect(await accept('Acme', acme)).toBe('Acme')
    await t.mutation(api.adapter.updateOne, { input: { model: 'organization', where: byId(acme), update: { name: 'Acme Inc', slug: 'Acme' } } })
    expect(await t.run(ctx => ctx.db.get('organization', acme as never))).toMatchObject({ name: 'Acme Inc', slug: 'Acme' })
    await rename(acme, 'studio')
    expect(await accept('acme')).toBeNull()
    expect(await mailTo('acme')).toBe(acme)
  })
})
