# Auth store contract

`AuthService` persists through two interfaces, `UsersStore` and `RefreshTokenStore` (`src/auth/stores.ts`). The SDK ships memory implementations; production deployments bring their own, backed by whatever database they run on.

Several guarantees the service depends on cannot be expressed in a TypeScript signature: `revokeIfActive` has to be atomic, `hasActiveInFamily` has to ignore expired tokens, emails have to stay unique under concurrent signups. The `@vizuh/apointoo-sdk/auth/testing` entry point turns those guarantees into checks you can run against your own stores.

## Verifying a custom store

Each suite takes a factory and returns a list of `{ name, run }` checks. `run` rejects with a descriptive `Error` when the store breaks the contract. The module depends only on Node built-ins, so it works with any test runner.

```typescript
import { describe, it } from "vitest";
import {
  authServiceContract,
  refreshTokenStoreContract,
  usersStoreContract,
} from "@vizuh/apointoo-sdk/auth/testing";

import { freshDatabase } from "./helpers";
import { myRefreshTokenStore, myUsersStore } from "../src/stores";

describe("myRefreshTokenStore honours the SDK contract", () => {
  for (const check of refreshTokenStoreContract(async () =>
    myRefreshTokenStore(await freshDatabase()),
  )) {
    it(check.name, check.run);
  }
});

describe("myUsersStore honours the SDK contract", () => {
  for (const check of usersStoreContract(async () =>
    myUsersStore(await freshDatabase()),
  )) {
    it(check.name, check.run);
  }
});

describe("AuthService works over my stores", () => {
  const makeStores = async () => {
    const db = await freshDatabase();
    return { users: myUsersStore(db), refreshTokens: myRefreshTokenStore(db) };
  };
  for (const check of authServiceContract(makeStores)) {
    it(check.name, check.run);
  }
});
```

The same list runs under `node:test`, or with no runner at all:

```typescript
for (const check of refreshTokenStoreContract(makeStore)) {
  await check.run(); // throws on the first violation
}
```

### The factory

The factory is called once per check and must return a **fresh, empty** store each time (it may be async). For a database-backed store that means a new collection, schema or namespace per call, or wiping the one you reuse. Checks such as "`firstByRole` returns null when there is no such user" fail against leftover data.

Run the checks against the real database or its emulator. Atomicity is a property of the database round trip, and a mock of the driver will not reproduce the race.

### Options

| Option        | Default                      | Purpose                                                                                                                                                                                                                                     |
| ------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `concurrency` | `16`                         | Number of parallel calls in the concurrency checks.                                                                                                                                                                                         |
| `unknownId`   | `'0123456789abcdef01234567'` | A well-formed id that refers to nothing. Used for the missing-id checks and as the `userId` of tokens in the refresh-token suite. Change it if your store's ids are neither opaque strings nor 24-character hex (for example UUID columns). |

### What is checked

`refreshTokenStoreContract`:

- `insert` assigns distinct ids; `findByHash` returns every field the service writes, unchanged, and `null` for an unknown hash.
- `revokeIfActive` returns `true` once for a live token and stamps `revokedAt` with the current time; returns `false` for a token already revoked by any path and for an unknown id.
- N concurrent `revokeIfActive` calls on one token produce exactly one `true`.
- `revoke` is unconditional and idempotent. `revokeFamily` revokes every token of that family, leaves other families alone, and leaves `hasActiveInFamily` false.
- `hasActiveInFamily` is true only for a token that is neither revoked nor expired; after a rotation it is true again once the successor is inserted.
- `touch` moves `lastUsedAt` forward and changes nothing else.

`usersStoreContract`:

- `insert` assigns `id`, `createdAt` and `updatedAt` and preserves the written fields; a new user is not suspended.
- `findById` and `findByEmail` return the inserted user and `null` when there is none. Emails are passed the way the service passes them, already trimmed and lower-cased.
- `insert` rejects a duplicate email, including when N inserts of the same email run at once.
- `firstByRole` returns a user with that role, or `null`.
- `updatePassword` replaces the hash only. `updateStatus('suspended')` stamps `suspendedAt`, `updateStatus('active')` clears it, and both are a no-op for a missing id.

`authServiceContract` runs a real `AuthService` over your stores: signup and login, refresh rotation, reuse immediately after a rotation (benign), a burst of concurrent refreshes, reuse after logout, reuse of a token revoked longer ago than the grace window, expired tokens, suspension and reactivation, and the first-admin bootstrap.

### Known limitation of the memory users store

`memoryUsersStore` does not enforce unique emails, so it fails the two uniqueness checks. It is meant for tests and single-process demos where `AuthService` checks `findByEmail` before every insert. A production store needs a unique index (or an equivalent transaction) on the normalised email.
