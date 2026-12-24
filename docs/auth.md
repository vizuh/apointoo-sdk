# Auth

The `auth` module is a small, storage-agnostic session core: password hashing, short-lived access tokens, rotated refresh tokens, and the user provisioning rules around them. It is exported from the `@vizuh/apointoo-sdk/auth` entry point and its source lives in `src/auth/`.

## What it is and what it is not

It provides:

- `AuthService`: signup, provisioning, login, external-identity login, access-token verification, refresh rotation, and session revocation.
- `UsersStore` and `RefreshTokenStore`: the two persistence contracts you implement for your database.
- `memoryUsersStore()` and `memoryRefreshTokenStore()`: in-process implementations for tests and local development.
- `hashPassword`, `verifyPassword`, `validatePassword`: argon2id hashing and the password length policy.
- `issueAccessToken`, `verifyAccessToken`: the JWT helpers `AuthService` uses internally.
- `AuthError` and the `AuthErrorCode` union.

It does not provide any of the following. The consumer owns them:

- **No HTTP layer.** There are no routes, cookies, headers, CSRF handling, or rate limiting. `AuthService` takes and returns plain values.
- **No MFA.** A correct password (or a call to `loginExternal`) is the only factor the module knows about.
- **No email verification.** `signup` stores whatever address it is given after trimming and lowercasing it. It does not validate the address format and never sends mail.
- **No password reset or password change flow.** `UsersStore.updatePassword` exists on the store contract, but `AuthService` never calls it. A consumer that builds a reset flow calls `hashPassword` and the store itself, and decides whether to revoke existing sessions.
- **No suspension API.** `AuthService` reads `User.status` but never writes it. The consumer calls `UsersStore.updateStatus`.
- **No audit logging.** The service emits no events. Record logins, refreshes, and failures in your route layer.
- **No permission checks.** `User.permissions` is stored when passed to `provisionUser`, but it is not included in the access token and is never evaluated by the module.
- **No access-token revocation list.** Access tokens are stateless and remain valid until they expire.

## Wiring `AuthService`

`AuthServiceConfig` has five fields:

| Field               | Type                | Required | Default                          |
| ------------------- | ------------------- | -------- | -------------------------------- |
| `jwtSecret`         | `Uint8Array`        | yes      | none                             |
| `users`             | `UsersStore`        | yes      | none                             |
| `refreshTokens`     | `RefreshTokenStore` | yes      | none                             |
| `accessTtlSeconds`  | `number`            | no       | `ACCESS_TOKEN_TTL_SECONDS` (300) |
| `refreshTtlSeconds` | `number`            | no       | 2592000 (30 days)                |

The constructor throws a plain `Error` (not an `AuthError`) when `jwtSecret.byteLength` is below 32. The TTL values are used as given; the constructor does not range-check them.

`auth.accessTtlSeconds` is a getter that returns the effective access-token lifetime, whether it came from the config or from the default.

### With the memory stores

```ts
import { randomBytes } from "node:crypto";

import {
  AuthService,
  memoryRefreshTokenStore,
  memoryUsersStore,
} from "@vizuh/apointoo-sdk/auth";

const auth = new AuthService({
  jwtSecret: randomBytes(32),
  users: memoryUsersStore(),
  refreshTokens: memoryRefreshTokenStore(),
});

await auth.provisionFirstAdmin({
  email: "admin@example.com",
  password: "a-long-passphrase",
});
const pair = await auth.login("admin@example.com", "a-long-passphrase");
const claims = await auth.verifyAccess(pair.accessToken);
// claims: { sub: 'usr_...', tids: ['*'], role: 'platform_admin' }
```

The memory stores keep everything in `Map`s inside the process. State is lost on restart and is not shared between instances, so they are suitable for tests and single-process development only.

### With custom stores

```ts
import {
  AuthService,
  type RefreshTokenStore,
  type UsersStore,
} from "@vizuh/apointoo-sdk/auth";

declare const users: UsersStore; // your implementation
declare const refreshTokens: RefreshTokenStore; // your implementation

const auth = new AuthService({
  jwtSecret: new TextEncoder().encode(process.env.AUTH_JWT_SECRET ?? ""),
  accessTtlSeconds: 15 * 60,
  refreshTtlSeconds: 14 * 24 * 60 * 60,
  users,
  refreshTokens,
});
```

`AUTH_JWT_SECRET` is an illustrative variable name; the module reads no environment variables itself. The same secret must be given to every instance that issues or verifies tokens.

## Store contracts

### `UsersStore`

```ts
interface UsersStore {
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  firstByRole(role: Role): Promise<User | null>;
  insert(user: Omit<User, "id" | "createdAt" | "updatedAt">): Promise<User>;
  updatePassword(id: string, passwordHash: string): Promise<void>;
  updateStatus(id: string, status: UserStatus): Promise<void>;
}
```

| Method           | Called by                                                                  | Contract                                                                                                                   |
| ---------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `findByEmail`    | `signup`, `provisionUser`, `provisionFirstAdmin`, `login`, `loginExternal` | Receives an address that `AuthService` has already trimmed and lowercased. Return `null` when there is no match.           |
| `findById`       | `refresh`                                                                  | Return `null` when the user no longer exists; `refresh` turns that into `USER_GONE`.                                       |
| `firstByRole`    | `provisionFirstAdmin`                                                      | Return any one user with that role, or `null`. Used only to check whether a `platform_admin` already exists.               |
| `insert`         | `signup`, `provisionUser`, `provisionFirstAdmin`                           | Assign `id`, `createdAt`, and `updatedAt` and return the full `User`.                                                      |
| `updatePassword` | never called by `AuthService`                                              | Provided for consumer-owned password change and reset flows.                                                               |
| `updateStatus`   | never called by `AuthService`                                              | Set `suspendedAt` when moving to `'suspended'` and clear it when moving to `'active'`. A no-op when the id does not exist. |

`AuthService` checks for a duplicate email with `findByEmail` and then calls `insert` as two separate steps. Two concurrent signups for the same address can both pass the check, so a durable store should also enforce uniqueness on the email column itself. The same applies to `provisionFirstAdmin`: the "no platform admin exists yet" check and the insert are not one atomic operation.

`UserStatus` is `'active' | 'suspended'`. The type is used by the store contract but is not re-exported from the `auth` entry point, so spell the union out (or derive it with `NonNullable<User['status']>`) in your own store.

`User.status` is optional. An absent value is treated as active; only the exact value `'suspended'` blocks a user.

### `RefreshTokenStore`

```ts
interface RefreshTokenStore {
  findByHash(tokenHash: string): Promise<RefreshToken | null>;
  insert(token: Omit<RefreshToken, "id">): Promise<RefreshToken>;
  revoke(id: string): Promise<void>;
  revokeIfActive(id: string): Promise<boolean>;
  revokeFamily(family: string): Promise<void>;
  hasActiveInFamily(family: string): Promise<boolean>;
  touch(id: string): Promise<void>;
}
```

| Method              | Called by                                            | Contract                                                                                                                    |
| ------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `findByHash`        | `refresh`, `revokeSession`                           | Look a row up by its `tokenHash` (hex SHA-256 of the raw token). Return revoked and expired rows too; `refresh` needs them. |
| `insert`            | every successful `login`, `loginExternal`, `refresh` | Assign `id` and return the full row.                                                                                        |
| `revokeIfActive`    | `refresh`                                            | Atomic conditional revoke. See below.                                                                                       |
| `revokeFamily`      | `refresh` (reuse and suspension), `revokeSession`    | Set `revokedAt` on every row of the family that is not already revoked.                                                     |
| `hasActiveInFamily` | `refresh` (grace decision)                           | See below.                                                                                                                  |
| `revoke`            | never called by `AuthService`                        | Unconditional single-row revoke, available to the consumer.                                                                 |
| `touch`             | never called by `AuthService`                        | Update `lastUsedAt`, available to the consumer. `lastUsedAt` is otherwise only set once, when the row is inserted.          |

Do not delete revoked rows as soon as they are revoked. Reuse detection depends on finding the revoked row: a token whose row has been deleted is reported as `INVALID_REFRESH` and its family is not revoked.

#### `revokeIfActive` must be atomic

`revokeIfActive(id)` must set `revokedAt` only if it is currently `null`, and must return `true` only to the one caller whose write actually made that change. Every other caller, including one racing at the same instant, must get `false`. It also returns `false` when the row does not exist.

This is the rotation claim. `refresh` reads the row, then calls `revokeIfActive`; the return value tells it whether it won the rotation or lost a race against another request holding the same token. A read followed by a separate write is not sufficient, because two requests can both read `revokedAt === null` before either writes. Implement it as a single conditional write, for example `UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL` and return whether exactly one row was affected, or the equivalent compare-and-set in your database.

#### What `hasActiveInFamily` means

`hasActiveInFamily(family)` returns `true` when at least one row in the family is both not revoked (`revokedAt === null`) and not expired (`expiresAt` is in the future).

`refresh` uses it to tell two kinds of revocation apart:

- A **rotation** revokes one token and inserts its successor, so the family still has a live row.
- A **family revoke** (logout through `revokeSession`, a suspension, or a reuse response) leaves no live row.

Only the first kind is eligible for the grace window described below.

`AuthService` feature-detects this method at runtime with `typeof store.hasActiveInFamily === 'function'`. A store object that lacks it still works, with stricter behaviour: there is no grace window at all, and every reuse or lost rotation race revokes the family. The TypeScript interface declares the method as required, so this fallback only matters for store implementations compiled against an older version of the interface.

## Token model

### Access token

A JWT signed with HS256 using `jwtSecret`.

| Claim  | Value                                                 |
| ------ | ----------------------------------------------------- |
| `iss`  | `'apointoo'`                                          |
| `sub`  | `User.id`                                             |
| `tids` | `User.authorizedTenants` (`['*']` means every tenant) |
| `role` | `'platform_admin'`, `'tenant_admin'`, or `'operator'` |
| `iat`  | issue time                                            |
| `exp`  | issue time plus the access TTL                        |

The default lifetime is 5 minutes (`ACCESS_TOKEN_TTL_SECONDS`). Override it with `AuthServiceConfig.accessTtlSeconds`.

`verifyAccess(token)` checks the signature, requires the `apointoo` issuer and the HS256 algorithm, and then validates the claim shapes: `sub` must be a non-empty string, `tids` must be a non-empty array of strings, and `role` must be one of the three known roles. It returns `AccessClaims` (`sub`, `tids`, `role`).

Verification is stateless. It does not load the user, so it does not notice that a user has been suspended or deleted, or that their role or tenant list has changed. Those changes take effect the next time the session refreshes. A longer access TTL therefore means fewer refresh round trips and a longer window before such a change is enforced.

### Refresh token

An opaque random string (32 random bytes, base64url encoded). It is not a JWT and carries no claims. The store only ever receives its SHA-256 hash in `RefreshToken.tokenHash`; the raw value exists only in the `TokenPair` returned to the caller.

The default lifetime is 30 days. Override it with `AuthServiceConfig.refreshTtlSeconds`. Every successful refresh mints a new token with a full new lifetime, so the expiry slides: a session that keeps refreshing has no absolute maximum age.

### Families and sessions

- A **family** (`fam_...`) is created by each `login` or `loginExternal` call. Every token minted by rotating within that login shares the family. Revocation is family-wide: `revokeSession`, suspension, and reuse detection all call `revokeFamily`.
- A **session id** (`sess_...`) is also created per login and is copied unchanged onto every rotated token, so it identifies one login across rotations.

Each stored row also records `userId`, `expiresAt`, `revokedAt`, `lastUsedAt`, a copy of the user's `authorizedTenants` at mint time, and the optional `ip` and `userAgent` from the `RequestContext` passed to `login`, `loginExternal`, or `refresh`.

The `authorizedTenants` copy on the row is informational. `AuthService` does not read it back: on every refresh the new access token's `tids` and `role` come from the current user record returned by `UsersStore.findById`.

### `TokenPair`

```ts
interface TokenPair {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
}
```

## Refresh rotation

`refresh(rawRefreshToken, ctx?)` hashes the token, loads the row, and then applies these rules in order.

1. **Unknown token.** No row for the hash: throw `INVALID_REFRESH`. Nothing is revoked.
2. **Already revoked token.** The row has `revokedAt` set. The request is treated as a benign late race only if all of the following hold:
   - the store implements `hasActiveInFamily`;
   - the revocation happened no more than `REFRESH_REUSE_GRACE_MS` (60 000 ms) ago;
   - the token itself has not expired;
   - `hasActiveInFamily(family)` returns `true`.

   If so, the user is loaded and checked (rule 4) and a new **sibling** pair is minted in the same family with the same session id. Otherwise the whole family is revoked and `REUSED_REFRESH` is thrown.

3. **Expired token.** The row is not revoked but `expiresAt` has passed: throw `EXPIRED_REFRESH`. Nothing is revoked.
4. **User check.** The user is loaded by `userId`. If the user no longer exists, throw `USER_GONE` (nothing is revoked). If the user is suspended, revoke the whole family and throw `ACCOUNT_SUSPENDED`.
5. **Rotation claim.** Call `revokeIfActive(id)`.
   - `true`: this request won the rotation. Mint the successor pair in the same family with the same session id.
   - `false` and the store implements `hasActiveInFamily`: another request holding the same token won the rotation between this request's read and its claim. This is a concurrent race by construction, so a sibling pair is minted in the same family. The grace window timer is not consulted on this path.
   - `false` and the store does not implement `hasActiveInFamily`: revoke the whole family and throw `REUSED_REFRESH`.

Things that follow from these rules:

- **Rule 2 runs before rule 3.** Presenting a token that is both revoked and expired is a reuse, not an expiry: the family is revoked and the error is `REUSED_REFRESH`.
- **Reuse detection.** Replaying a rotated token after the grace window revokes every live token in the family, including the legitimate holder's current one. The legitimate holder's next refresh then also fails with `REUSED_REFRESH` and they must log in again.
- **The grace window exists for parallel requests.** A client that fires several requests with the same refresh cookie at once (for example a browser restoring a backgrounded tab) would otherwise log itself out. Inside the window, each of those requests receives its own valid pair, and all of the pairs belong to the same family.
- **Family revokes are never resurrected.** After `revokeSession`, a suspension, or a reuse response, the family has no live token, so `hasActiveInFamily` is `false` and a replay fails with `REUSED_REFRESH` even if it arrives within milliseconds.
- **The grace window is also a replay window.** For up to 60 seconds after a rotation, anyone holding the just-rotated token can mint a sibling pair, and can do so more than once. The sibling is a full member of the family, and is removed by any later family revoke. Treat refresh tokens as secrets for their whole life, not only until they are rotated.
- **Suspension is checked before every mint**, including the grace mint.

`revokeSession(rawRefreshToken)` revokes the whole family of the given token. It is the logout primitive. It resolves without error when the token is unknown.

## Suspension

A user is suspended when `User.status === 'suspended'`. The consumer sets that through `UsersStore.updateStatus`.

- `login` throws `ACCOUNT_SUSPENDED`, but only after the password has been verified. A wrong password for a suspended account still returns `INVALID_CREDENTIALS`, so the code does not reveal the account's state to someone who does not know the password.
- `loginExternal` throws `ACCOUNT_SUSPENDED` as soon as the user is found. There is no password step to gate it on.
- `refresh` throws `ACCOUNT_SUSPENDED` and revokes the whole family. A second attempt with the same token then fails with `REUSED_REFRESH`.
- `verifyAccess` is unaffected. Access tokens issued before the suspension stay valid until they expire, so a suspended user keeps access for at most one access TTL. If that window is too long for an endpoint, load the user in the route and check `status` there.

Setting the status back to `'active'` allows new logins. It does not restore families that were revoked while the user was suspended.

## Creating users

All three methods trim and lowercase the email, reject an address that already exists with `EMAIL_TAKEN`, and hash the password with `hashPassword` (which enforces the password policy). None of them issues tokens; call `login` afterwards.

|                               | `signup`                          | `provisionUser`                                                                               | `provisionFirstAdmin`                                      |
| ----------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Intended caller               | public self-registration route    | authenticated admin route                                                                     | seed or bootstrap script                                   |
| Input                         | `{ email, password, tenantId }`   | `{ email, password, authorizedTenants, role, permissions? }` plus the caller's `AccessClaims` | `{ email, password }`                                      |
| Resulting `role`              | always `'operator'`               | as given                                                                                      | always `'platform_admin'`                                  |
| Resulting `authorizedTenants` | always `[tenantId]`               | as given, must be a non-empty array                                                           | always `['*']`                                             |
| Authorization                 | none                              | `callerClaims.role` must be `'platform_admin'`                                                | allowed only while no `platform_admin` exists              |
| Specific errors               | `EMAIL_TAKEN`, `INVALID_PASSWORD` | `FORBIDDEN`, `EMAIL_TAKEN`, `INVALID_PASSWORD`                                                | `BOOTSTRAP_NOT_ALLOWED`, `EMAIL_TAKEN`, `INVALID_PASSWORD` |

### `signup`

The role and tenant scope are fixed by the method, not taken from input, so a public route cannot be used to create a privileged or multi-tenant account. Public registration routes should call only this method.

`signup` does not check that `tenantId` refers to a real tenant. Resolve and validate the tenant in the route before calling it.

### `provisionUser`

```ts
const user = await auth.provisionUser(
  {
    email: "agency@example.com",
    password: "a-long-passphrase",
    authorizedTenants: ["tenant-a", "tenant-b"],
    role: "tenant_admin",
  },
  callerClaims,
);
```

`callerClaims` must be the result of `verifyAccess` on the caller's own access token. The method trusts the object it is given: it checks `callerClaims.role` and nothing else, so never build that object from request input.

It throws `FORBIDDEN` when the caller is not a `platform_admin`, and also when `authorizedTenants` is not a non-empty array. Only a `platform_admin` can provision users through this method, including other platform admins and `['*']` scopes.

### `provisionFirstAdmin`

Creates the first `platform_admin` when there is no authenticated caller yet. It succeeds only while `UsersStore.firstByRole('platform_admin')` returns `null`; afterwards it throws `BOOTSTRAP_NOT_ALLOWED` and further admins must be created with `provisionUser`. Run it from a seed script, not from a route.

## `loginExternal` and its trust boundary

```ts
const pair = await auth.loginExternal(
  { email: verifiedEmail },
  { ip, userAgent },
);
```

`loginExternal` issues a session for an existing user identified by email alone. It exists for "sign in with an identity provider" flows.

**It performs no credential verification of any kind.** Whoever calls it with an email receives a session for that account. Before calling it, the route must have:

1. authenticated the user with the external provider, including full validation of the provider's token (signature, issuer, audience, expiry); and
2. confirmed that the provider attests ownership of the email address (for example an `email_verified` claim that is `true`).

Never pass it an address that came from unauthenticated or unverified input.

Apart from the missing password check it behaves like `login`:

- the email is trimmed and lowercased;
- an unknown email throws `INVALID_CREDENTIALS`. There is no automatic signup; external identities only map onto users that already exist;
- a suspended account throws `ACCOUNT_SUSPENDED`;
- success mints a pair with a new family and a new session id, and that pair rotates and revokes exactly like one from `login`.

The stored password hash is not read.

## Errors

Every failure below is an `AuthError` with `name === 'AuthError'` and a `code` property. Branch on `code`, not on `message`.

```ts
import { AuthError } from "@vizuh/apointoo-sdk/auth";

try {
  await auth.login(email, password);
} catch (err) {
  if (err instanceof AuthError && err.code === "INVALID_CREDENTIALS") {
    // respond with a generic 401
  }
  throw err;
}
```

| Code                    | Thrown by                                                                                           | When                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID_CREDENTIALS`   | `login`, `loginExternal`                                                                            | The email is unknown, or (for `login`) the password does not match. The two cases are deliberately indistinguishable by code.                                   |
| `ACCOUNT_SUSPENDED`     | `login`, `loginExternal`, `refresh`                                                                 | The user's status is `'suspended'`. `login` only reaches this after a correct password. `refresh` also revokes the family.                                      |
| `INVALID_TOKEN`         | `verifyAccess`, `verifyAccessToken`                                                                 | The access token is malformed, has a bad signature, the wrong issuer or algorithm, or claims that fail validation (`sub`, `tids`, `role`).                      |
| `EXPIRED_TOKEN`         | `verifyAccess`, `verifyAccessToken`                                                                 | The access token is otherwise acceptable but past its `exp`.                                                                                                    |
| `INVALID_REFRESH`       | `refresh`                                                                                           | No stored row matches the refresh token.                                                                                                                        |
| `EXPIRED_REFRESH`       | `refresh`                                                                                           | The refresh token is not revoked but is past `expiresAt`.                                                                                                       |
| `REUSED_REFRESH`        | `refresh`                                                                                           | A revoked refresh token was presented outside the grace rules, or a rotation race was lost on a store without `hasActiveInFamily`. The family is revoked first. |
| `USER_GONE`             | `refresh`                                                                                           | The refresh token is valid but `UsersStore.findById` returned `null`.                                                                                           |
| `EMAIL_TAKEN`           | `signup`, `provisionUser`, `provisionFirstAdmin`                                                    | A user with the normalized email already exists.                                                                                                                |
| `FORBIDDEN`             | `provisionUser`                                                                                     | The caller's claims are not `platform_admin`, or `authorizedTenants` is not a non-empty array.                                                                  |
| `BOOTSTRAP_NOT_ALLOWED` | `provisionFirstAdmin`                                                                               | A `platform_admin` already exists.                                                                                                                              |
| `INVALID_PASSWORD`      | `validatePassword`, `hashPassword`, and through it `signup`, `provisionUser`, `provisionFirstAdmin` | The password is not a string, is shorter than 8 characters, or is longer than 1024 characters.                                                                  |

Order of checks, which decides the code when more than one applies:

- `signup`: `EMAIL_TAKEN`, then `INVALID_PASSWORD`.
- `provisionUser`: `FORBIDDEN`, then `EMAIL_TAKEN`, then `INVALID_PASSWORD`.
- `provisionFirstAdmin`: `BOOTSTRAP_NOT_ALLOWED`, then `EMAIL_TAKEN`, then `INVALID_PASSWORD`.

Two failures are not `AuthError`s: the constructor's secret-length check throws a plain `Error`, and anything a store throws propagates unchanged.

## Passwords

### Policy

`validatePassword(plain)` enforces length only:

- the value must be a string;
- at least `MIN_PASSWORD_LENGTH` (8) characters;
- at most `MAX_PASSWORD_LENGTH` (1024) characters.

Length is the JavaScript string length. There are no character-class, dictionary, or breach-list rules; add those in the consumer if required. The upper bound limits how much input is accepted before hashing work begins.

The policy is applied when a password is hashed, not when it is verified. `login` passes any input straight to `verifyPassword`, which simply fails to match.

### Hashing

`hashPassword(plain)` validates the password and hashes it with argon2id through `@node-rs/argon2`:

| Parameter   | Value               |
| ----------- | ------------------- |
| Algorithm   | argon2id            |
| Memory cost | 19 456 KiB (19 MiB) |
| Time cost   | 2 iterations        |
| Parallelism | 1                   |

`verifyPassword(plain, stored)` returns `true` or `false`. It returns `false` rather than throwing when verification itself fails, for example when the stored value is not a parseable hash.

```ts
import { hashPassword, verifyPassword } from "@vizuh/apointoo-sdk/auth";

const stored = await hashPassword("a-long-passphrase");
const ok = await verifyPassword("a-long-passphrase", stored); // true
```

## Security checklist for route authors

The module is honest with its caller and leaves the HTTP surface to you. Before exposing it:

**Secret**

- [ ] `jwtSecret` is at least 32 bytes of high-entropy random data. The constructor checks the length only; it cannot tell a random secret from 32 predictable bytes.
- [ ] The secret comes from your secret manager, is never committed, and is identical on every instance. Changing it invalidates all outstanding access tokens.

**Email enumeration**

- [ ] The public signup route does not forward `EMAIL_TAKEN`. Return the same response body and status for a new and an existing address, and log the real code on the server only.
- [ ] The signup route does comparable work on both branches. `signup` throws `EMAIL_TAKEN` before it hashes anything, so the duplicate path returns much faster than the success path unless the route compensates (for example by hashing a throwaway password).
- [ ] The login route returns one generic message for `INVALID_CREDENTIALS`. Note that `login` returns immediately for an unknown email and only runs argon2 for a known one, so response time can still distinguish the two; rate limiting and equalizing work in the route are the consumer's responsibility.
- [ ] `ACCOUNT_SUSPENDED` from `login` is safe to show, because it is only reached with the correct password. `ACCOUNT_SUSPENDED` from `loginExternal` is reached without one, so decide whether your provider flow should surface it.
- [ ] `EMAIL_TAKEN` from `provisionUser` and `provisionFirstAdmin` can be shown as is. Those callers are already privileged.

**Cookies and token transport**

- [ ] The access-token cookie's `maxAge` is derived from `auth.accessTtlSeconds` (or from `pair.accessExpiresAt`), not from a hard-coded 300. A cookie that outlives the token sends expired tokens; a cookie that expires early forces needless refreshes. The same applies to the refresh cookie and `pair.refreshExpiresAt`.
- [ ] Both cookies are `HttpOnly`, `Secure`, and have an explicit `SameSite` policy. The refresh cookie is scoped to the refresh and logout paths where possible.
- [ ] The raw refresh token is never logged and never stored server-side. Only its hash belongs in the database.
- [ ] After every successful `refresh`, the route overwrites both cookies with the new pair.

**Refresh and logout**

- [ ] `REUSED_REFRESH`, `INVALID_REFRESH`, `EXPIRED_REFRESH`, `USER_GONE`, and `ACCOUNT_SUSPENDED` from `refresh` all clear the cookies and send the user back to login.
- [ ] `REUSED_REFRESH` is logged and monitored. It is the signal for a possibly stolen refresh token.
- [ ] Logout calls `revokeSession` with the refresh token and then clears the cookies. Remember that the access token stays valid until it expires.
- [ ] Your `RefreshTokenStore.revokeIfActive` is a single atomic conditional write, and revoked rows are retained at least until their `expiresAt`.

**Authorization**

- [ ] Every protected route calls `verifyAccess` and then enforces `tids` and `role` itself. The module verifies tokens; it does not authorize requests. Remember that `['*']` in `tids` means every tenant.
- [ ] `provisionUser` receives claims that came from `verifyAccess`, never from the request body.
- [ ] `loginExternal` is reachable only after the provider's token has been validated and the email is attested as verified.
- [ ] `provisionFirstAdmin` is not reachable from any route.
- [ ] Login, signup, and refresh routes are rate limited. The module does no throttling or lockout.
- [ ] Request bodies are size limited before they reach `signup` or `login`.
