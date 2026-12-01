import { randomBytes } from 'node:crypto'
import argon2 from 'argon2'

export interface PasswordHasher {
  hash(password: string): Promise<string>
  /** Resolves `false` on mismatch; rejects only if `hash` is malformed. */
  verify(hash: string, password: string): Promise<boolean>
}

/** argon2id with the library's default cost parameters (64 MiB, t=3, p=4). */
export function createArgon2PasswordHasher(): PasswordHasher {
  return {
    hash: (password) => argon2.hash(password, { type: argon2.argon2id }),
    verify: (hash, password) => argon2.verify(hash, password),
  }
}

export interface PasswordVerifier {
  /**
   * Checks `password` against `hash`. With `hash === null` (unknown account) it
   * verifies against a dummy hash and resolves `false`, so both paths cost one
   * full verification and response timing does not reveal which emails exist.
   */
  verify(hash: string | null, password: string): Promise<boolean>
}

export function createPasswordVerifier(hasher: PasswordHasher): PasswordVerifier {
  // Computed on first use, not at start-up, and recomputed if hashing failed.
  let dummyHash: Promise<string> | undefined
  const getDummyHash = (): Promise<string> => {
    dummyHash ??= hasher.hash(randomBytes(32).toString('base64url')).catch((err: unknown) => {
      dummyHash = undefined
      throw err
    })
    return dummyHash
  }

  return {
    async verify(hash, password) {
      if (hash === null) {
        await hasher.verify(await getDummyHash(), password)
        return false
      }
      return hasher.verify(hash, password)
    },
  }
}
