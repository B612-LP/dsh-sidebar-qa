import { describe, expect, it } from 'vitest'
import { isNearBottom } from '../src/client/scroll-follow.ts'

describe('direct answer scroll following', () => {
  it('follows when at or near the bottom', () => {
    expect(isNearBottom(600, 1000, 400)).toBe(true)
    expect(isNearBottom(520, 1000, 400)).toBe(true)
    expect(isNearBottom(0, 300, 400)).toBe(true)
  })
  it('stops following when the reader moves away and resumes at the bottom', () => {
    expect(isNearBottom(519, 1000, 400)).toBe(false)
    expect(isNearBottom(600, 1000, 400)).toBe(true)
  })
})
