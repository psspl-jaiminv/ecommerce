/** A user as exposed to clients. Never carries the password hash. */
export interface PublicUser {
  readonly id: string
  readonly email: string
  readonly createdAt: Date
}

/** Credential lookup result; only the login flow sees `passwordHash`. */
export interface UserCredentials {
  readonly user: PublicUser
  readonly passwordHash: string
}

export interface NewUser {
  /** Already normalised (trimmed, lower-cased). */
  readonly email: string
  readonly passwordHash: string
}

/** A stored refresh token. The raw token is never stored; it is looked up by its SHA-256. */
export interface RefreshTokenRecord {
  readonly id: string
  readonly userId: string
  readonly familyId: string
  readonly expiresAt: Date
  readonly revokedAt: Date | null
}

export interface NewRefreshToken {
  readonly userId: string
  readonly familyId: string
  readonly tokenHash: Buffer
  readonly expiresAt: Date
}
