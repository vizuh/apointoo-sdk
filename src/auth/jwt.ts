import { jwtVerify, SignJWT } from 'jose'

import { type AccessClaims, AuthError, type Role } from './types.js'

const ISSUER = 'apointoo'
// Default access-token TTL: 5 minutes (ADR-015). It is a default, not a fixed value:
// override it per service with `AuthServiceConfig.accessTtlSeconds`, or per call
// with the `ttlSeconds` argument of `issueAccessToken`.
const ACCESS_TTL_SECONDS = 5 * 60
const ROLES: readonly Role[] = ['platform_admin', 'tenant_admin', 'operator']

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string')
}

export async function issueAccessToken(
  claims: AccessClaims,
  secret: Uint8Array,
  ttlSeconds: number = ACCESS_TTL_SECONDS,
): Promise<string> {
  return new SignJWT({
    tids: claims.tids,
    role: claims.role,
    ...(claims.mfaEnrolled !== undefined && { mfaEnrolled: claims.mfaEnrolled }),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ISSUER)
    .setSubject(claims.sub)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(secret)
}

/** Result of {@link verifyAccessTokenDetailed}: the claims plus the token's time bounds. */
export interface VerifiedAccessToken {
  claims: AccessClaims
  /** The `iat` claim (one-second precision). Undefined when the token carries no numeric `iat`. */
  issuedAt: Date | undefined
  /** The `exp` claim (one-second precision). Undefined when the token carries no numeric `exp`. */
  expiresAt: Date | undefined
}

function numericDate(value: unknown): Date | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? new Date(value * 1000) : undefined
}

/**
 * Same checks and errors as {@link verifyAccessToken}, from a single signature verification, but
 * also returns when the token was issued and when it expires.
 */
export async function verifyAccessTokenDetailed(
  token: string,
  secret: Uint8Array,
): Promise<VerifiedAccessToken> {
  let payload: Record<string, unknown>
  try {
    const result = await jwtVerify(token, secret, { issuer: ISSUER, algorithms: ['HS256'] })
    payload = result.payload as Record<string, unknown>
  } catch (err: unknown) {
    const name = (err as { name?: string })?.name
    if (name === 'JWTExpired') throw new AuthError('EXPIRED_TOKEN', 'access token expired')
    throw new AuthError('INVALID_TOKEN', 'access token invalid')
  }
  const sub = payload.sub
  if (typeof sub !== 'string' || sub.length === 0) {
    throw new AuthError('INVALID_TOKEN', 'access token invalid')
  }
  const tids = payload.tids
  // An empty array is valid: a user may hold no tenant scope yet.
  if (!isStringArray(tids)) {
    throw new AuthError('INVALID_TOKEN', 'access token invalid')
  }
  const role = payload.role
  if (typeof role !== 'string' || !ROLES.includes(role as Role)) {
    throw new AuthError('INVALID_TOKEN', 'access token invalid')
  }
  const mfaEnrolled = payload.mfaEnrolled
  if (mfaEnrolled !== undefined && typeof mfaEnrolled !== 'boolean') {
    throw new AuthError('INVALID_TOKEN', 'access token invalid')
  }
  const claims: AccessClaims = {
    sub,
    tids,
    role: role as Role,
    ...(mfaEnrolled !== undefined && { mfaEnrolled }),
  }
  return { claims, issuedAt: numericDate(payload.iat), expiresAt: numericDate(payload.exp) }
}

export async function verifyAccessToken(token: string, secret: Uint8Array): Promise<AccessClaims> {
  return (await verifyAccessTokenDetailed(token, secret)).claims
}

export const ACCESS_TOKEN_TTL_SECONDS = ACCESS_TTL_SECONDS
