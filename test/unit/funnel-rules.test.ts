import { describe, expect, test } from 'vitest'
import { campaignOf, funnelValue, isSourceAnswer, weekOf, WEEK_MS } from '../../src/convex/events/funnel'

// The growth funnel's rules, without a deployment: weeks and values.

describe('weeks and values', () => {
  test('a week starts on Monday, 00:00 UTC', () => {
    const wednesday = Date.UTC(2026, 9, 28, 15, 30)
    expect(new Date(weekOf(wednesday)).toISOString()).toBe('2026-10-26T00:00:00.000Z')
    expect(weekOf(Date.UTC(2026, 9, 26))).toBe(Date.UTC(2026, 9, 26))
    expect(weekOf(Date.UTC(2026, 10, 1, 23, 59)) + WEEK_MS).toBe(Date.UTC(2026, 10, 2))
  })

  test('a value is trimmed, lower case and bounded; none is "direct"', () => {
    expect(funnelValue('  Autumn ')).toBe('autumn')
    expect(funnelValue('')).toBe('direct')
    expect(funnelValue(undefined)).toBe('direct')
    expect(funnelValue('x'.repeat(100))).toHaveLength(64)
    // Never half an emoji, which Convex refuses to store.
    expect(funnelValue(`${'x'.repeat(63)}🎨 autumn`)).toBe('x'.repeat(63))
  })

  test('a campaign is the UTM campaign, else its source', () => {
    expect(campaignOf({ source: 'newsletter', campaign: 'Autumn' })).toBe('autumn')
    expect(campaignOf({ source: 'newsletter' })).toBe('newsletter')
    expect(campaignOf({ medium: 'email' })).toBeNull()
    expect(campaignOf(undefined)).toBeNull()
  })

  test('an answer is a short lower-case name', () => {
    expect(isSourceAnswer('ai-assistant')).toBe(true)
    expect(isSourceAnswer('AI')).toBe(false)
    expect(isSourceAnswer('a'.repeat(33))).toBe(false)
  })
})
