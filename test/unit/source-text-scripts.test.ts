import { describe, expect, it } from 'vitest'
import { scriptsOf } from '../../src/source-text'

// What decides whether a page is private is read from its scripts, so a
// block the reader misses is a rule nobody applies.
describe('scriptsOf', () => {
  it('reads every script block of a .vue file, however its tags are written', () => {
    const page = '<script lang="ts">\nconst a = 1\n</script >\n<template><p>Page</p></template>\n<SCRIPT setup>\nconst b = 2\n</SCRIPT\n>\n'
    expect(scriptsOf('page.vue', page).map(script => script.trim())).toEqual(['const a = 1', 'const b = 2'])
  })

  it('reads any other file whole', () => {
    expect(scriptsOf('page.ts', 'const tag = "<script>x</script>"')).toEqual(['const tag = "<script>x</script>"'])
  })
})
