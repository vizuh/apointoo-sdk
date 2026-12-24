/**
 * Bulk session revocation by watermark.
 *
 * A consumer ends every session of a user by stamping `User.sessionsRevokedAt`
 * (the watermark) and then revoking that user's active refresh rows. The
 * watermark is what makes the sweep airtight: a refresh that presents a row
 * minted at or before it is refused by `AuthService.refresh` even when the
 * row-level revocation has not landed yet, or landed inside the reuse grace
 * window. Write the watermark FIRST, then revoke the rows.
 */

/**
 * True when a token or session issued at `issuedAt` is ended by `watermark`.
 *
 * - no watermark: never revoked
 * - watermark set, issue time unknown or invalid: revoked (fail closed)
 * - ties count as revoked
 */
export function revokedByWatermark(
  issuedAt: Date | undefined,
  watermark: Date | undefined,
): boolean {
  if (!watermark) return false
  if (!issuedAt || Number.isNaN(issuedAt.getTime())) return true
  return issuedAt.getTime() <= watermark.getTime()
}

/**
 * When a refresh row was minted: its `createdAt`, or for a row stored before
 * that field existed (or by a store that does not persist it), `expiresAt`
 * minus the refresh lifetime, since the mint path sets
 * `expiresAt = mint time + refresh lifetime`.
 */
export function refreshTokenIssuedAt(
  row: { createdAt?: Date; expiresAt: Date },
  refreshTtlSeconds: number,
): Date {
  return row.createdAt ?? new Date(row.expiresAt.getTime() - refreshTtlSeconds * 1000)
}
