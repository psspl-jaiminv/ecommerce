import { describe, expect, it, vi } from 'vitest'
import { fakePasswordHasher } from '../../test/fakes.js'
import { createArgon2PasswordHasher, createPasswordVerifier, type PasswordHasher } from './passwords.js'

describe('argon2 password hasher', () => {
  const hasher = createArgon2PasswordHasher()

  it('produces salted argon2id hashes that verify only the right password', async () => {
    const [a, b] = await Promise.all([hasher.hash('correct horse'), hasher.hash('correct horse')])

    expect(a).toMatch(/^\$argon2id\$/)
    expect(a).not.toBe(b)
    expect(await hasher.verify(a, 'correct horse')).toBe(true)
    expect(await hasher.verify(a, 'wrong horse')).toBe(false)
  })
})

describe('password verifier', () => {
  function spiedHasher(): PasswordHasher & {
    hash: ReturnType<typeof vi.fn<PasswordHasher['hash']>>
    verify: ReturnType<typeof vi.fn<PasswordHasher['verify']>>
  } {
    return {
      hash: vi.fn(fakePasswordHasher.hash),
      verify: vi.fn(fakePasswordHasher.verify),
    }
  }

  it('verifies against the stored hash', async () => {
    const verifier = createPasswordVerifier(fakePasswordHasher)

    expect(await verifier.verify('fake-hash:secret', 'secret')).toBe(true)
    expect(await verifier.verify('fake-hash:secret', 'other')).toBe(false)
  })

  it('still runs a full verification for an unknown account, and fails', async () => {
    const hasher = spiedHasher()
    const verifier = createPasswordVerifier(hasher)

    expect(await verifier.verify(null, 'secret')).toBe(false)
    expect(hasher.verify).toHaveBeenCalledTimes(1)
    expect(hasher.verify.mock.calls[0]?.[1]).toBe('secret')
  })

  it('fails even if the password happens to match the dummy hash', async () => {
    const hasher = spiedHasher()
    hasher.verify.mockResolvedValue(true)

    expect(await createPasswordVerifier(hasher).verify(null, 'anything')).toBe(false)
  })

  it('computes the dummy hash lazily and only once', async () => {
    const hasher = spiedHasher()
    const verifier = createPasswordVerifier(hasher)
    expect(hasher.hash).not.toHaveBeenCalled()

    await verifier.verify(null, 'a')
    await verifier.verify(null, 'b')

    expect(hasher.hash).toHaveBeenCalledTimes(1)
  })

  it('retries computing the dummy hash after a failure', async () => {
    const hasher = spiedHasher()
    hasher.hash.mockRejectedValueOnce(new Error('out of memory'))
    const verifier = createPasswordVerifier(hasher)

    await expect(verifier.verify(null, 'a')).rejects.toThrow('out of memory')
    expect(await verifier.verify(null, 'a')).toBe(false)
    expect(hasher.hash).toHaveBeenCalledTimes(2)
  })
})
