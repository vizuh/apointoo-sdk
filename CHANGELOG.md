# Changelog

Notable public changes to `@vizuh/apointoo-sdk` are recorded here.

## [Unreleased]

## [0.13.0] - unreleased

Brings the public SDK in line with what the Apointoo dashboard needs. Not yet
tagged.

### Breaking

- Requires zod 4: the `zod` dependency and peer dependency move from `^3.23.0`
  to `^4.6.6`. This resolves GHSA-mrhx-c7xc-m3w5.
- Built-in validation messages in `INPUT_INVALID` `issues[].message` use zod 4
  wording. Custom SDK messages, field paths and issue ordering are unchanged.
- `capturedAt` (attribution and consent vector) follows RFC 3339 strictly:
  seconds are required and the offset must be `Z` or `+hh:mm` / `-hh:mm`.
- `memoryUsersStore().insert` throws `EMAIL_TAKEN` for a duplicate email. It
  used to accept it and orphan the first user.

### Security

- `AuthService.refresh` no longer mints a sibling pair when its rotation claim
  is lost to a revocation. A lost claim gets the grace mint only if the family
  still has a live successor; otherwise `REUSED_REFRESH` is thrown.
- `AuthService.login` performs one argon2id verify against a per-process dummy
  hash when the email has no account, so the unknown-email and wrong-password
  paths do the same hashing work. Consumers that added their own dummy verify
  in the route should remove it.
- Stray local files (dotfiles, dot-directories, `*.local*`, env files) under
  shipped directories are excluded from the package. `npm run check:pack`
  verifies the pack contents and runs in CI.
- Raised the optional `hono` dependency floor to `^4.13.28`.

### Added

- Auth: `verifyAccessToken` accepts an empty `tids` array (a user with no
  tenant scope yet), matching issuance.
- Auth: optional `mfaEnrolled` on `User` and `AccessClaims`. A hint for route
  layers; the consumer owns MFA.
- Auth: bulk session revocation. `User.sessionsRevokedAt`,
  `RefreshToken.createdAt`, the `SESSION_REVOKED` error code, and the helpers
  `revokedByWatermark` and `refreshTokenIssuedAt`.
- Auth: `AuthService.issueSession`, `revokeAllSessions`, `changePassword` and
  `verifyAccessDetailed`; `verifyAccessTokenDetailed`; optional
  `RefreshTokenStore.revokeAllForUser`.
- Auth: `isAuthError`, `isAuthErrorCode`, `AUTH_ERROR_CODES`, and the
  `UserStatus` type export.
- Auth: `@vizuh/apointoo-sdk/auth/password-policy`, a browser-safe entry point
  for the password length policy.
- Auth: `@vizuh/apointoo-sdk/auth/testing`, executable contract suites for
  custom `UsersStore` and `RefreshTokenStore` implementations.
- Consent vector accepts optional `jurisdiction` and `policyVersions`; both
  survive audit sanitisation. `browserIdsSchema` accepts `li_gc`.
- `attributionSchema` / `Attribution` and `attributionChannelSchema` /
  `AttributionChannel` as neutral aliases of the booking-named exports.
- `DOMAIN_EVENT_TYPES` and `isDomainEventType`.
- `checkConversionActionName`, a non-throwing screen for externally sourced
  conversion action names, with `HEALTH_TERM_DENYLIST` (English, best effort).
- `./adapters/state/memory` subpath export.
- `docs/auth.md` and `docs/auth-store-contract.md`.

### Changed

- The optional `mongodb` dependency accepts `^6.13.0 || ^7.9.0`. The 7.x
  driver requires Node.js 20.19 or later; the SDK's own `engines` floor is
  unchanged.
- `UsersStore.insert` is documented as required to reject duplicate emails
  atomically.

## [0.12.2] - 2026-07-09

First public source release.

### Included

- Headless booking pipeline and adapter contracts
- BLVD, Recal, direct-confirm, memory, and OpenDental scaffold adapters
- Durable state, queue, outbox, audit, ledger, and idempotency surfaces
- JWT authentication with refresh-token rotation
- Attribution and conversion-reporting contracts
- Reserve with Google feed building and publishing

### Security

- Audit payloads use a strict allow-list before persistence
- Suspended users cannot rotate refresh-token families
- Conversion action names and payloads are validated at runtime

### Fixed

- Reserve with Google service descriptions avoid duplicate name values
- Conversion selection recognizes `gclid`, `gbraid`, and `wbraid`

Earlier private development history was intentionally excluded from the public
repository because it contained operational and tenant-specific planning.
