export type Role = 'platform_admin' | 'tenant_admin' | 'operator'

export type UserStatus = 'active' | 'suspended'

export interface User {
  id: string
  email: string
  passwordHash: string
  /**
   * Tenant access scope per ADR-018 §9.
   * - `['*']` = platform admin (cross-tenant access)
   * - `['acme-1', 'acme-2']` = agency / multi-tenant operator
   * - `['example-tenant']` = single-tenant operator
   * Replaces the prior scalar `tenantId: string | null` model.
   */
  authorizedTenants: string[]
  role: Role
  /**
   * Account lifecycle status (kit #84). Absent = `'active'` on rows created
   * before this field was introduced — backwards compatible.
   * Suspended users cannot log in or refresh tokens.
   */
  status?: UserStatus
  /** Populated when `status` transitions to `'suspended'`. */
  suspendedAt?: Date
  /**
   * Bulk session revocation watermark. Every refresh session minted at or
   * before this instant is revoked: `AuthService.refresh` refuses it with
   * `SESSION_REVOKED`. Absent = no bulk revocation has happened. Consumers
   * stamp it through their own store (write it before revoking the rows).
   */
  sessionsRevokedAt?: Date
  permissions?: string[]
  /**
   * Whether the user has completed MFA enrollment. Optional: absent means the
   * consumer does not track MFA for this user. The SDK only copies the value
   * into the access token as a hint (see `AccessClaims.mfaEnrolled`). It never
   * enrolls, challenges or verifies a second factor; the consumer owns that.
   */
  mfaEnrolled?: boolean
  createdAt: Date
  updatedAt: Date
}

export interface RefreshToken {
  id: string
  sessionId: string
  userId: string
  /**
   * Snapshot of the user's `authorizedTenants` at token mint time. Stored on
   * the refresh row so future access-token issues reuse the original scope —
   * if the user's tenant access is later revoked, those changes only take
   * effect at next login (when a fresh refresh-token family is established).
   */
  authorizedTenants: string[]
  tokenHash: string
  family: string
  revokedAt: Date | null
  /**
   * When this row was minted. Set by `AuthService` on every insert. Absent on
   * rows stored before the field existed and on stores that do not persist
   * it; readers then fall back to `expiresAt` minus the refresh lifetime.
   */
  createdAt?: Date
  lastUsedAt: Date
  expiresAt: Date
  ip?: string
  userAgent?: string
}

export interface AccessClaims {
  sub: string
  /** Tenant access scope, mirrors `User.authorizedTenants`. `['*']` = cross-tenant. */
  tids: string[]
  role: Role
  /**
   * Optional MFA enrollment hint, mirrors `User.mfaEnrolled` at mint time.
   * Present only when the user record defines it, so tokens minted for users
   * without the field are unchanged. Route layers can read it to steer a user
   * toward enrollment or gate sensitive routes. It is a hint, not proof that a
   * second factor was presented for this session: the consumer owns MFA
   * enrollment and verification.
   */
  mfaEnrolled?: boolean
}

export interface TokenPair {
  accessToken: string
  refreshToken: string
  accessExpiresAt: Date
  refreshExpiresAt: Date
}

export interface RequestContext {
  ip?: string
  userAgent?: string
}

/**
 * Every code an `AuthError` can carry, as a runtime value. `AuthErrorCode` is
 * derived from this tuple so the type and the runtime list cannot drift.
 */
export const AUTH_ERROR_CODES = [
  'INVALID_CREDENTIALS',
  'INVALID_TOKEN',
  'EXPIRED_TOKEN',
  'INVALID_REFRESH',
  'EXPIRED_REFRESH',
  'REUSED_REFRESH',
  'USER_GONE',
  'EMAIL_TAKEN',
  'FORBIDDEN',
  'ACCOUNT_SUSPENDED',
  'SESSION_REVOKED',
  'BOOTSTRAP_NOT_ALLOWED',
  'INVALID_PASSWORD',
] as const

export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[number]

export class AuthError extends Error {
  readonly code: AuthErrorCode

  constructor(code: AuthErrorCode, message: string) {
    super(message)
    this.name = 'AuthError'
    this.code = code
  }
}
