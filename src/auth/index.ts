export { AuthService, type AuthServiceConfig, REFRESH_REUSE_GRACE_MS } from './service.js'
export { memoryRefreshTokenStore, memoryUsersStore } from './memory.js'
export {
  hashPassword,
  validatePassword,
  verifyPassword,
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
} from './password.js'
export {
  ACCESS_TOKEN_TTL_SECONDS,
  issueAccessToken,
  verifyAccessToken,
  verifyAccessTokenDetailed,
  type VerifiedAccessToken,
} from './jwt.js'
export { refreshTokenIssuedAt, revokedByWatermark } from './revocation.js'
export type { RefreshTokenStore, UsersStore } from './stores.js'
export { isAuthError, isAuthErrorCode } from './guards.js'
export {
  type AccessClaims,
  AUTH_ERROR_CODES,
  AuthError,
  type AuthErrorCode,
  type RefreshToken,
  type RequestContext,
  type Role,
  type TokenPair,
  type User,
  type UserStatus,
} from './types.js'
