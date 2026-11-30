import { describe, expect, test } from 'bun:test'
import { dice, normalize } from '../src/shared/fuzzy'

describe('matching', () => {
  test('normalize strips noise', () => {
    expect(normalize('Get Lucky (feat. Pharrell Williams) - Radio Edit')).toBe('get lucky')
    expect(normalize('Hey Jude - Remastered 2015')).toBe('hey jude')
  })
  test('dice', () => {
    expect(dice('Mr. Brightside', 'Mr Brightside')).toBe(1)
    expect(dice('Hello', 'Goodbye')).toBeLessThan(0.3)
  })
})
