import { AuthError } from './types.js'

/**
 * Password policy enforced at all hash entry points (signup, provisionUser,
 * provisionFirstAdmin, password reset).
 *
 * This module is browser-safe: its import graph contains only relative,
 * dependency-free files (no native addon, no `node:` builtin), so client code
 * can import it from `@vizuh/apointoo-sdk/auth/password-policy` to share the
 * exact limits the server enforces. The hashing functions live in
 * `./password.js`, which depends on a native argon2 binding.
 *
 * - Min 8 chars: basic floor; OWASP recommends at least 8 for memorable passwords.
 * - Max 1024 chars: argon2id cost is independent of plaintext length once
 *   BLAKE2b digests it, but the bound caps CPU+memory the body parser will
 *   accept before hashing, blunts the DoS-via-huge-password vector, and
 *   matches what most password managers comfortably produce.
 *
 * Throws `AuthError('INVALID_PASSWORD', ...)` synchronously before any hash work.
 */
export const MIN_PASSWORD_LENGTH = 8
export const MAX_PASSWORD_LENGTH = 1024

export function validatePassword(plain: unknown): void {
  if (typeof plain !== 'string') {
    throw new AuthError('INVALID_PASSWORD', 'password must be a string')
  }
  if (plain.length < MIN_PASSWORD_LENGTH) {
    throw new AuthError(
      'INVALID_PASSWORD',
      `password must be at least ${MIN_PASSWORD_LENGTH} characters`,
    )
  }
  if (plain.length > MAX_PASSWORD_LENGTH) {
    throw new AuthError(
      'INVALID_PASSWORD',
      `password must be at most ${MAX_PASSWORD_LENGTH} characters`,
    )
  }
}
