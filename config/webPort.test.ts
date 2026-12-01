import { describe, expect, it } from 'vitest'
import { DEFAULT_WEB_PORT, parseWebPort } from './webPort'

describe('parseWebPort', () => {
  it.each([undefined, '', '   '])('falls back to 5173 for %j', (raw) => {
    expect(parseWebPort(raw)).toBe(DEFAULT_WEB_PORT)
    expect(DEFAULT_WEB_PORT).toBe(5173)
  })

  it.each([
    ['5180', 5180],
    [' 5180 ', 5180],
    ['1', 1],
    ['65535', 65535],
  ])('parses %j as %i', (raw, expected) => {
    expect(parseWebPort(raw)).toBe(expected)
  })

  it.each(['abc', '0', '65536', '-1', '51.8', '5e3', '0x1435', '5180abc', '+5180'])(
    'rejects %j with a clear error',
    (raw) => {
      expect(() => parseWebPort(raw)).toThrow(`WEB_PORT must be a whole number from 1 to 65535, got "${raw}"`)
    },
  )
})
