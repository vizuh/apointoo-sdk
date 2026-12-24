import { AUTH_ERROR_CODES, type AuthError, type AuthErrorCode } from './types.js'

const AUTH_ERROR_CODE_SET: ReadonlySet<string> = new Set(AUTH_ERROR_CODES)

/** True when `value` is one of the codes an `AuthError` can carry. */
export function isAuthErrorCode(value: unknown): value is AuthErrorCode {
  return typeof value === 'string' && AUTH_ERROR_CODE_SET.has(value)
}

/**
 * Detect an `AuthError` without relying on `instanceof`.
 *
 * When this package is compiled into several bundles (for example separate
 * middleware and route handler bundles), each bundle gets its own `AuthError`
 * class, so `err instanceof AuthError` is false for a genuine auth error that
 * was thrown in another bundle. This guard matches on the stable shape
 * instead: an `Error` whose `name` is `'AuthError'` and whose `code` is a
 * known `AuthErrorCode`.
 *
 * Both conditions are required, so unrelated errors that merely carry a
 * string `code` (Node system errors such as `ENOENT`) are rejected.
 */
export function isAuthError(err: unknown): err is AuthError {
  return (
    err instanceof Error &&
    err.name === 'AuthError' &&
    isAuthErrorCode((err as { code?: unknown }).code)
  )
}
