import { describe, expect, it } from 'vitest'
import { postLoginPath } from './redirect.ts'

describe('postLoginPath', () => {
  it('returns the saved location with its query and hash', () => {
    expect(postLoginPath({ from: { pathname: '/orders', search: '?page=2', hash: '#x' } })).toBe('/orders?page=2#x')
  })

  it.each([
    ['no state', undefined],
    ['a non-object state', 'oops'],
    ['state without from', { other: 1 }],
    ['a non-string pathname', { from: { pathname: 42 } }],
    ['a relative pathname', { from: { pathname: 'orders' } }],
    ['the login page itself', { from: { pathname: '/login' } }],
    ['the signup page', { from: { pathname: '/signup' } }],
  ])('falls back to / for %s', (_label, state) => {
    expect(postLoginPath(state)).toBe('/')
  })
})
