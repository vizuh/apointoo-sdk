/**
 * Executable contract for custom `UsersStore` / `RefreshTokenStore`
 * implementations.
 *
 * The suites here are framework-agnostic: each one returns a list of
 * `{ name, run }` checks, and `run` rejects with a descriptive `Error` when
 * the store violates the contract. Wire them into any test runner (or a plain
 * script) by looping over the list. See `docs/auth-store-contract.md`.
 *
 * Every check is derived from the documented contract in `stores.ts` and from
 * what `AuthService` relies on at its call sites.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { inspect } from "node:util";

import { AuthService, REFRESH_REUSE_GRACE_MS } from "./service.js";
import type { RefreshTokenStore, UsersStore } from "./stores.js";
import {
  AuthError,
  type AuthErrorCode,
  type RefreshToken,
  type TokenPair,
  type User,
} from "./types.js";

/** One contract check. `run` rejects with a descriptive `Error` on violation. */
export interface ContractCheck {
  readonly name: string;
  readonly run: () => Promise<void>;
}

/**
 * Returns a fresh, EMPTY store on every call. Checks never share state, so a
 * database-backed factory should hand out an isolated collection / namespace
 * (or wipe the one it reuses) each time it is called.
 */
export type StoreFactory<T> = () => T | Promise<T>;

export interface StoreContractOptions {
  /**
   * How many parallel calls the concurrency checks fire. Default 16.
   */
  concurrency?: number;
  /**
   * An id that is well-formed for the store under test but refers to nothing.
   * Used for the "missing id" checks and as the owning `userId` of tokens in
   * the refresh-token suite. The default is a 24-character hex string, which
   * is valid both for stores with opaque string ids and for stores that
   * require ObjectId-shaped ids.
   */
  unknownId?: string;
}

const DEFAULT_CONCURRENCY = 16;
const DEFAULT_UNKNOWN_ID = "0123456789abcdef01234567";
const HOUR_MS = 60 * 60 * 1000;

// ─────────────────────────────────────────────────────────────────────────────
// Assertion helpers
// ─────────────────────────────────────────────────────────────────────────────

function fmt(value: unknown): string {
  return inspect(value, { depth: 4, breakLength: Infinity });
}

function same(actual: unknown, expected: unknown, what: string): void {
  assert.deepStrictEqual(
    actual,
    expected,
    `${what}: expected ${fmt(expected)}, got ${fmt(actual)}`,
  );
}

function isDate(value: unknown, what: string): asserts value is Date {
  assert.ok(
    value instanceof Date && !Number.isNaN(value.getTime()),
    `${what}: expected a valid Date, got ${fmt(value)}`,
  );
}

function sameInstant(actual: unknown, expected: Date, what: string): void {
  isDate(actual, what);
  assert.ok(
    actual.getTime() === expected.getTime(),
    `${what}: expected ${expected.toISOString()}, got ${actual.toISOString()}`,
  );
}

function present<T>(value: T | null | undefined, what: string): T {
  assert.ok(
    value !== null && value !== undefined,
    `${what}: expected a value, got ${fmt(value)}`,
  );
  return value;
}

function nonEmptyString(value: unknown, what: string): asserts value is string {
  assert.ok(
    typeof value === "string" && value.length > 0,
    `${what}: expected a non-empty string, got ${fmt(value)}`,
  );
}

async function rejectsWithCode(
  promise: Promise<unknown>,
  code: AuthErrorCode,
  what: string,
): Promise<void> {
  let outcome: string;
  try {
    await promise;
    outcome = "it resolved";
  } catch (err) {
    if (err instanceof AuthError && err.code === code) return;
    outcome = `it rejected with ${fmt(err)}`;
  }
  assert.fail(`${what}: expected AuthError ${code}, but ${outcome}`);
}

function tag(): string {
  return randomBytes(6).toString("hex");
}

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function check(name: string, run: () => Promise<void>): ContractCheck {
  return { name, run };
}

// ─────────────────────────────────────────────────────────────────────────────
// RefreshTokenStore
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Contract checks for a `RefreshTokenStore`.
 *
 * `makeStore` must return a fresh, empty store on every call.
 */
export function refreshTokenStoreContract(
  makeStore: StoreFactory<RefreshTokenStore>,
  options: StoreContractOptions = {},
): readonly ContractCheck[] {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const unknownId = options.unknownId ?? DEFAULT_UNKNOWN_ID;

  /** The exact shape `AuthService` writes when it mints a pair. */
  function tokenInput(
    overrides: Partial<Omit<RefreshToken, "id">> = {},
  ): Omit<RefreshToken, "id"> {
    return {
      sessionId: `sess_${tag()}`,
      userId: unknownId,
      authorizedTenants: ["tenant-a"],
      tokenHash: sha256(tag()),
      family: `fam_${tag()}`,
      revokedAt: null,
      lastUsedAt: new Date(),
      expiresAt: new Date(Date.now() + HOUR_MS),
      ...overrides,
    };
  }

  return [
    check(
      "refresh tokens: insert assigns a distinct, non-empty string id",
      async () => {
        const store = await makeStore();
        const a = await store.insert(tokenInput());
        const b = await store.insert(tokenInput());
        nonEmptyString(a.id, "insert().id");
        nonEmptyString(b.id, "insert().id");
        assert.ok(
          a.id !== b.id,
          `two inserts returned the same id ${fmt(a.id)}`,
        );
      },
    ),

    check(
      "refresh tokens: findByHash round trip preserves every field the service writes",
      async () => {
        const store = await makeStore();
        const input = tokenInput({
          authorizedTenants: ["tenant-a", "tenant-b"],
          ip: "203.0.113.7",
          userAgent: "contract-suite/1.0",
        });
        const inserted = await store.insert(input);
        const found = present(
          await store.findByHash(input.tokenHash),
          "findByHash(inserted hash)",
        );
        for (const [label, token] of [
          ["insert() result", inserted],
          ["findByHash() result", found],
        ] as const) {
          same(token.id, inserted.id, `${label} id`);
          same(token.sessionId, input.sessionId, `${label} sessionId`);
          same(token.userId, input.userId, `${label} userId`);
          same(
            token.authorizedTenants,
            input.authorizedTenants,
            `${label} authorizedTenants`,
          );
          same(token.tokenHash, input.tokenHash, `${label} tokenHash`);
          same(token.family, input.family, `${label} family`);
          same(token.revokedAt, null, `${label} revokedAt`);
          sameInstant(
            token.lastUsedAt,
            input.lastUsedAt,
            `${label} lastUsedAt`,
          );
          sameInstant(token.expiresAt, input.expiresAt, `${label} expiresAt`);
          same(token.ip, input.ip, `${label} ip`);
          same(token.userAgent, input.userAgent, `${label} userAgent`);
        }
      },
    ),

    check(
      "refresh tokens: optional ip and userAgent stay absent when not written",
      async () => {
        const store = await makeStore();
        const input = tokenInput();
        await store.insert(input);
        const found = present(
          await store.findByHash(input.tokenHash),
          "findByHash(inserted hash)",
        );
        same(found.ip, undefined, "ip");
        same(found.userAgent, undefined, "userAgent");
      },
    ),

    check(
      "refresh tokens: findByHash returns null for an unknown hash",
      async () => {
        const store = await makeStore();
        await store.insert(tokenInput());
        same(
          await store.findByHash(sha256("never-inserted")),
          null,
          "findByHash(unknown hash)",
        );
      },
    ),

    check(
      "refresh tokens: revokeIfActive on a live token returns true and stamps revokedAt",
      async () => {
        const store = await makeStore();
        const input = tokenInput();
        const token = await store.insert(input);
        same(
          await store.revokeIfActive(token.id),
          true,
          "revokeIfActive(live token)",
        );
        const found = present(
          await store.findByHash(input.tokenHash),
          "findByHash after revoke",
        );
        isDate(found.revokedAt, "revokedAt after revokeIfActive");
        // AuthService measures the reuse grace window from this timestamp, so it
        // has to be "now" on the same clock the service runs on.
        const skew = Math.abs(Date.now() - found.revokedAt.getTime());
        assert.ok(
          skew <= REFRESH_REUSE_GRACE_MS,
          `revokedAt must be the time of revocation; it is ${skew}ms away from the local clock`,
        );
      },
    ),

    check(
      "refresh tokens: revokeIfActive on an already revoked token returns false",
      async () => {
        const store = await makeStore();
        const viaConditional = await store.insert(tokenInput());
        same(
          await store.revokeIfActive(viaConditional.id),
          true,
          "first revokeIfActive",
        );
        same(
          await store.revokeIfActive(viaConditional.id),
          false,
          "second revokeIfActive",
        );

        const viaRevoke = await store.insert(tokenInput());
        await store.revoke(viaRevoke.id);
        same(
          await store.revokeIfActive(viaRevoke.id),
          false,
          "revokeIfActive after revoke()",
        );

        const viaFamily = await store.insert(tokenInput());
        await store.revokeFamily(viaFamily.family);
        same(
          await store.revokeIfActive(viaFamily.id),
          false,
          "revokeIfActive after revokeFamily()",
        );
      },
    ),

    check(
      "refresh tokens: revokeIfActive on an unknown id returns false",
      async () => {
        const store = await makeStore();
        same(
          await store.revokeIfActive(unknownId),
          false,
          "revokeIfActive(unknown id)",
        );
      },
    ),

    check(
      `refresh tokens: ${concurrency} concurrent revokeIfActive calls on one token yield exactly one true`,
      async () => {
        const store = await makeStore();
        const input = tokenInput();
        const token = await store.insert(input);
        const results = await Promise.all(
          Array.from({ length: concurrency }, () =>
            store.revokeIfActive(token.id),
          ),
        );
        const winners = results.filter((r) => r === true).length;
        assert.ok(
          winners === 1,
          `revokeIfActive must be atomic: expected exactly one of ${concurrency} concurrent ` +
            `callers to get true, but ${winners} did. A read-then-write implementation lets ` +
            `several refreshes win the same rotation.`,
        );
        assert.ok(
          results.every((r) => typeof r === "boolean"),
          `revokeIfActive must resolve to a boolean, got ${fmt(results)}`,
        );
        const found = present(
          await store.findByHash(input.tokenHash),
          "findByHash after race",
        );
        isDate(found.revokedAt, "revokedAt after the race");
      },
    ),

    check(
      "refresh tokens: revoke is unconditional and idempotent",
      async () => {
        const store = await makeStore();
        const input = tokenInput();
        const token = await store.insert(input);
        await store.revoke(token.id);
        await store.revoke(token.id);
        const found = present(
          await store.findByHash(input.tokenHash),
          "findByHash after revoke",
        );
        isDate(found.revokedAt, "revokedAt after revoke()");
        same(
          await store.hasActiveInFamily(input.family),
          false,
          "hasActiveInFamily after revoke()",
        );
        // Unknown ids are a no-op, never an error.
        await store.revoke(unknownId);
      },
    ),

    check(
      "refresh tokens: revokeFamily revokes every token of the family and only that family",
      async () => {
        const store = await makeStore();
        const family = `fam_${tag()}`;
        const first = tokenInput({ family });
        const second = tokenInput({ family });
        const other = tokenInput();
        await store.insert(first);
        await store.insert(second);
        await store.insert(other);

        await store.revokeFamily(family);

        for (const input of [first, second]) {
          const found = present(
            await store.findByHash(input.tokenHash),
            "findByHash(family member)",
          );
          isDate(
            found.revokedAt,
            "revokedAt of a family member after revokeFamily",
          );
        }
        same(
          await store.hasActiveInFamily(family),
          false,
          "hasActiveInFamily(revoked family)",
        );
        const untouched = present(
          await store.findByHash(other.tokenHash),
          "findByHash(other family)",
        );
        same(
          untouched.revokedAt,
          null,
          "revokedAt of a token in another family",
        );
        same(
          await store.hasActiveInFamily(other.family),
          true,
          "hasActiveInFamily(other family)",
        );
        // Idempotent, and a no-op for a family that does not exist.
        await store.revokeFamily(family);
        await store.revokeFamily(`fam_${tag()}`);
      },
    ),

    check(
      "refresh tokens: hasActiveInFamily is true for a live token and false for an unknown family",
      async () => {
        const store = await makeStore();
        const input = tokenInput();
        same(
          await store.hasActiveInFamily(input.family),
          false,
          "hasActiveInFamily(unknown family)",
        );
        await store.insert(input);
        same(
          await store.hasActiveInFamily(input.family),
          true,
          "hasActiveInFamily(live token)",
        );
      },
    ),

    check(
      "refresh tokens: an expired but unrevoked token does not count as active",
      async () => {
        const store = await makeStore();
        const family = `fam_${tag()}`;
        await store.insert(
          tokenInput({ family, expiresAt: new Date(Date.now() - HOUR_MS) }),
        );
        same(
          await store.hasActiveInFamily(family),
          false,
          "hasActiveInFamily(only an expired token)",
        );
        await store.insert(tokenInput({ family }));
        same(
          await store.hasActiveInFamily(family),
          true,
          "hasActiveInFamily(expired + live token)",
        );
      },
    ),

    check(
      "refresh tokens: rotation leaves a live successor in the family",
      async () => {
        const store = await makeStore();
        const family = `fam_${tag()}`;
        const old = await store.insert(tokenInput({ family }));
        same(
          await store.revokeIfActive(old.id),
          true,
          "revokeIfActive(old token)",
        );
        same(
          await store.hasActiveInFamily(family),
          false,
          "hasActiveInFamily before the successor",
        );
        await store.insert(tokenInput({ family, sessionId: old.sessionId }));
        same(
          await store.hasActiveInFamily(family),
          true,
          "hasActiveInFamily after the successor",
        );
        await store.revokeFamily(family);
        same(
          await store.hasActiveInFamily(family),
          false,
          "hasActiveInFamily after revokeFamily",
        );
      },
    ),

    check(
      "refresh tokens: touch updates lastUsedAt only and ignores unknown ids",
      async () => {
        const store = await makeStore();
        const input = tokenInput({
          lastUsedAt: new Date(Date.now() - HOUR_MS),
        });
        const token = await store.insert(input);
        await store.touch(token.id);
        const found = present(
          await store.findByHash(input.tokenHash),
          "findByHash after touch",
        );
        isDate(found.lastUsedAt, "lastUsedAt after touch");
        assert.ok(
          found.lastUsedAt.getTime() > input.lastUsedAt.getTime(),
          `touch must move lastUsedAt forward; it is still ${found.lastUsedAt.toISOString()}`,
        );
        same(found.revokedAt, null, "revokedAt after touch");
        sameInstant(found.expiresAt, input.expiresAt, "expiresAt after touch");
        same(found.family, input.family, "family after touch");
        await store.touch(unknownId);
      },
    ),
  ];
}

// ─────────────────────────────────────────────────────────────────────────────
// UsersStore
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Contract checks for a `UsersStore`.
 *
 * `makeStore` must return a fresh, empty store on every call.
 *
 * Emails are passed the way `AuthService` passes them: already trimmed and
 * lower-cased, both to `insert` and to `findByEmail`.
 */
export function usersStoreContract(
  makeStore: StoreFactory<UsersStore>,
  options: StoreContractOptions = {},
): readonly ContractCheck[] {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const unknownId = options.unknownId ?? DEFAULT_UNKNOWN_ID;

  type UserInput = Omit<User, "id" | "createdAt" | "updatedAt">;

  function userInput(overrides: Partial<UserInput> = {}): UserInput {
    return {
      email: `user-${tag()}@example.com`,
      passwordHash: `hash-${tag()}`,
      authorizedTenants: ["tenant-a"],
      role: "operator",
      ...overrides,
    };
  }

  return [
    check(
      "users: insert assigns id and timestamps and preserves the written fields",
      async () => {
        const store = await makeStore();
        const before = Date.now();
        const input = userInput({
          authorizedTenants: ["tenant-a", "tenant-b"],
          role: "tenant_admin",
          permissions: ["bookings:read", "bookings:write"],
        });
        const user = await store.insert(input);
        nonEmptyString(user.id, "insert().id");
        isDate(user.createdAt, "insert().createdAt");
        isDate(user.updatedAt, "insert().updatedAt");
        // Loose bound: tolerates a store that stamps on a server clock.
        for (const [label, at] of [
          ["createdAt", user.createdAt],
          ["updatedAt", user.updatedAt],
        ] as const) {
          assert.ok(
            Math.abs(at.getTime() - before) <= HOUR_MS,
            `${label} must be the insertion time, got ${at.toISOString()}`,
          );
        }
        same(user.email, input.email, "insert().email");
        same(user.passwordHash, input.passwordHash, "insert().passwordHash");
        same(
          user.authorizedTenants,
          input.authorizedTenants,
          "insert().authorizedTenants",
        );
        same(user.role, input.role, "insert().role");
        same(user.permissions, input.permissions, "insert().permissions");
        assert.ok(
          user.status !== "suspended",
          "a new user must not be suspended",
        );
        same(user.suspendedAt, undefined, "insert().suspendedAt");

        const other = await store.insert(userInput());
        assert.ok(
          other.id !== user.id,
          `two inserts returned the same id ${fmt(user.id)}`,
        );
      },
    ),

    check(
      "users: findById round trip returns the inserted user, null for a missing id",
      async () => {
        const store = await makeStore();
        const input = userInput({ permissions: ["bookings:read"] });
        const inserted = await store.insert(input);
        const found = present(
          await store.findById(inserted.id),
          "findById(inserted id)",
        );
        same(found.id, inserted.id, "findById().id");
        same(found.email, input.email, "findById().email");
        same(found.passwordHash, input.passwordHash, "findById().passwordHash");
        same(
          found.authorizedTenants,
          input.authorizedTenants,
          "findById().authorizedTenants",
        );
        same(found.role, input.role, "findById().role");
        same(found.permissions, input.permissions, "findById().permissions");
        sameInstant(
          found.createdAt,
          inserted.createdAt,
          "findById().createdAt",
        );
        sameInstant(
          found.updatedAt,
          inserted.updatedAt,
          "findById().updatedAt",
        );
        same(await store.findById(unknownId), null, "findById(missing id)");
      },
    ),

    check(
      "users: findByEmail finds the user by the normalised email the service passes",
      async () => {
        const store = await makeStore();
        // AuthService normalises with trim().toLowerCase() before every store call.
        const email = ` Mixed.Case-${tag()}@Example.COM `.trim().toLowerCase();
        await store.insert(userInput());
        const inserted = await store.insert(userInput({ email }));
        await store.insert(userInput());

        const found = present(
          await store.findByEmail(email),
          "findByEmail(normalised email)",
        );
        same(found.id, inserted.id, "findByEmail().id");
        same(found.email, email, "findByEmail().email");
        same(
          found.passwordHash,
          inserted.passwordHash,
          "findByEmail().passwordHash",
        );
        same(
          found.authorizedTenants,
          inserted.authorizedTenants,
          "findByEmail().authorizedTenants",
        );
        same(found.role, inserted.role, "findByEmail().role");
      },
    ),

    check(
      "users: findByEmail returns null for an email nobody has",
      async () => {
        const store = await makeStore();
        same(
          await store.findByEmail("nobody@example.com"),
          null,
          "findByEmail on an empty store",
        );
        await store.insert(userInput());
        same(
          await store.findByEmail("nobody@example.com"),
          null,
          "findByEmail(unknown email)",
        );
      },
    ),

    check(
      "users: insert rejects a second user with the same email",
      async () => {
        const store = await makeStore();
        const email = `dup-${tag()}@example.com`;
        const first = await store.insert(userInput({ email }));
        let rejected = false;
        try {
          await store.insert(userInput({ email }));
        } catch {
          rejected = true;
        }
        assert.ok(
          rejected,
          "insert must reject a duplicate email. AuthService checks findByEmail before insert, " +
            "but only the store can keep emails unique when two signups run at once.",
        );
        const found = present(
          await store.findByEmail(email),
          "findByEmail after duplicate insert",
        );
        same(
          found.id,
          first.id,
          "findByEmail must still return the original user",
        );
      },
    ),

    check(
      `users: ${concurrency} concurrent inserts of one email create exactly one user`,
      async () => {
        const store = await makeStore();
        const email = `race-${tag()}@example.com`;
        const results = await Promise.allSettled(
          Array.from({ length: concurrency }, () =>
            store.insert(userInput({ email })),
          ),
        );
        const created = results.flatMap((r) =>
          r.status === "fulfilled" ? [r.value] : [],
        );
        assert.ok(
          created.length === 1,
          `email must be unique: expected exactly one of ${concurrency} concurrent inserts of the ` +
            `same email to succeed, but ${created.length} did`,
        );
        const found = present(
          await store.findByEmail(email),
          "findByEmail after the race",
        );
        same(
          found.id,
          created[0]?.id,
          "findByEmail must return the one created user",
        );
      },
    ),

    check(
      "users: firstByRole returns a user with that role, null when there is none",
      async () => {
        const store = await makeStore();
        same(
          await store.firstByRole("platform_admin"),
          null,
          "firstByRole on an empty store",
        );
        await store.insert(userInput({ role: "operator" }));
        await store.insert(userInput({ role: "tenant_admin" }));
        // The bootstrap guard in provisionFirstAdmin depends on this being null.
        same(
          await store.firstByRole("platform_admin"),
          null,
          "firstByRole with no such role",
        );

        const admin = await store.insert(
          userInput({ role: "platform_admin", authorizedTenants: ["*"] }),
        );
        const found = present(
          await store.firstByRole("platform_admin"),
          "firstByRole('platform_admin')",
        );
        same(found.id, admin.id, "firstByRole().id");
        same(found.role, "platform_admin", "firstByRole().role");
        const operator = present(
          await store.firstByRole("operator"),
          "firstByRole('operator')",
        );
        same(operator.role, "operator", "firstByRole('operator').role");
      },
    ),

    check(
      "users: updatePassword replaces the hash and nothing else",
      async () => {
        const store = await makeStore();
        const input = userInput({ permissions: ["bookings:read"] });
        const user = await store.insert(input);
        const bystander = await store.insert(userInput());

        await store.updatePassword(user.id, "hash-rotated");

        const byId = present(
          await store.findById(user.id),
          "findById after updatePassword",
        );
        same(byId.passwordHash, "hash-rotated", "passwordHash via findById");
        same(byId.email, input.email, "email after updatePassword");
        same(
          byId.authorizedTenants,
          input.authorizedTenants,
          "authorizedTenants after updatePassword",
        );
        same(byId.role, input.role, "role after updatePassword");
        same(
          byId.permissions,
          input.permissions,
          "permissions after updatePassword",
        );
        sameInstant(
          byId.createdAt,
          user.createdAt,
          "createdAt after updatePassword",
        );
        isDate(byId.updatedAt, "updatedAt after updatePassword");
        assert.ok(
          byId.updatedAt.getTime() >= user.updatedAt.getTime(),
          "updatedAt must not move backwards on updatePassword",
        );
        // login() reads the hash through findByEmail.
        const byEmail = present(
          await store.findByEmail(input.email),
          "findByEmail after updatePassword",
        );
        same(
          byEmail.passwordHash,
          "hash-rotated",
          "passwordHash via findByEmail",
        );
        const other = present(
          await store.findById(bystander.id),
          "findById(other user)",
        );
        same(
          other.passwordHash,
          bystander.passwordHash,
          "passwordHash of another user",
        );
      },
    ),

    check(
      "users: updatePassword on a missing id does not throw or create a user",
      async () => {
        const store = await makeStore();
        await store.updatePassword(unknownId, "hash-orphan");
        same(
          await store.findById(unknownId),
          null,
          "findById(missing id) after updatePassword",
        );
      },
    ),

    check(
      "users: updateStatus('suspended') sets status and stamps suspendedAt",
      async () => {
        const store = await makeStore();
        const input = userInput();
        const user = await store.insert(input);
        const bystander = await store.insert(userInput());
        const before = Date.now();

        await store.updateStatus(user.id, "suspended");

        const found = present(
          await store.findById(user.id),
          "findById after suspension",
        );
        same(found.status, "suspended", "status after suspension");
        isDate(found.suspendedAt, "suspendedAt after suspension");
        assert.ok(
          Math.abs(found.suspendedAt.getTime() - before) <= HOUR_MS,
          `suspendedAt must be the suspension time, got ${found.suspendedAt.toISOString()}`,
        );
        same(
          found.passwordHash,
          input.passwordHash,
          "passwordHash after suspension",
        );
        same(found.email, input.email, "email after suspension");
        // login() reads the status through findByEmail, refresh() through findById.
        const byEmail = present(
          await store.findByEmail(input.email),
          "findByEmail after suspension",
        );
        same(byEmail.status, "suspended", "status via findByEmail");
        const other = present(
          await store.findById(bystander.id),
          "findById(other user)",
        );
        assert.ok(
          other.status !== "suspended",
          "suspending one user must not suspend another",
        );
      },
    ),

    check("users: updateStatus('active') clears suspendedAt", async () => {
      const store = await makeStore();
      const user = await store.insert(userInput());
      await store.updateStatus(user.id, "suspended");
      await store.updateStatus(user.id, "active");

      const found = present(
        await store.findById(user.id),
        "findById after reactivation",
      );
      same(found.status, "active", "status after reactivation");
      same(found.suspendedAt, undefined, "suspendedAt after reactivation");

      // Activating a user that was never suspended is also fine.
      const fresh = await store.insert(userInput());
      await store.updateStatus(fresh.id, "active");
      const stillActive = present(
        await store.findById(fresh.id),
        "findById(never suspended)",
      );
      same(stillActive.status, "active", "status of a never suspended user");
      same(
        stillActive.suspendedAt,
        undefined,
        "suspendedAt of a never suspended user",
      );
    }),

    check("users: updateStatus on a missing id is a no-op", async () => {
      const store = await makeStore();
      const user = await store.insert(userInput());
      await store.updateStatus(unknownId, "suspended");
      await store.updateStatus(unknownId, "active");
      same(
        await store.findById(unknownId),
        null,
        "findById(missing id) after updateStatus",
      );
      const found = present(
        await store.findById(user.id),
        "findById(existing user)",
      );
      assert.ok(
        found.status !== "suspended",
        "updateStatus on a missing id must not touch other users",
      );
    }),
  ];
}

// ─────────────────────────────────────────────────────────────────────────────
// End to end: a real AuthService over the supplied stores
// ─────────────────────────────────────────────────────────────────────────────

export interface AuthStores {
  users: UsersStore;
  refreshTokens: RefreshTokenStore;
}

/**
 * End-to-end checks: a real `AuthService` runs over the supplied stores
 * through login, refresh rotation, concurrent refresh, reuse once the grace
 * conditions no longer hold, and suspension.
 *
 * `makeStores` must return a fresh, empty pair of stores on every call.
 */
export function authServiceContract(
  makeStores: StoreFactory<AuthStores>,
  options: Pick<StoreContractOptions, "concurrency"> = {},
): readonly ContractCheck[] {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const password = "correct horse battery staple";

  async function setup() {
    const stores = await makeStores();
    const service = new AuthService({ jwtSecret: randomBytes(32), ...stores });
    const email = `e2e-${tag()}@example.com`;
    const user = await service.signup({
      email,
      password,
      tenantId: "tenant-a",
    });
    return { ...stores, service, email, user };
  }

  async function stored(
    store: RefreshTokenStore,
    raw: string,
    what: string,
  ): Promise<RefreshToken> {
    return present(
      await store.findByHash(sha256(raw)),
      `stored refresh token (${what})`,
    );
  }

  /** Writes a refresh token row directly, the way the service would, for states a live flow cannot reach quickly. */
  async function plant(
    store: RefreshTokenStore,
    user: User,
    overrides: Partial<Omit<RefreshToken, "id">>,
  ): Promise<string> {
    const raw = randomBytes(32).toString("base64url");
    await store.insert({
      sessionId: `sess_${tag()}`,
      userId: user.id,
      authorizedTenants: user.authorizedTenants,
      tokenHash: sha256(raw),
      family: `fam_${tag()}`,
      revokedAt: null,
      lastUsedAt: new Date(),
      expiresAt: new Date(Date.now() + HOUR_MS),
      ...overrides,
    });
    return raw;
  }

  return [
    check(
      "auth service: signup then login issues a verifiable pair backed by a stored token",
      async () => {
        const { service, refreshTokens, email, user } = await setup();
        const pair = await service.login(` ${email.toUpperCase()} `, password, {
          ip: "203.0.113.7",
          userAgent: "contract-suite/1.0",
        });
        const claims = await service.verifyAccess(pair.accessToken);
        same(claims.sub, user.id, "access token sub");
        same(claims.tids, ["tenant-a"], "access token tids");
        same(claims.role, "operator", "access token role");

        const row = await stored(refreshTokens, pair.refreshToken, "login");
        same(row.userId, user.id, "stored userId");
        same(row.authorizedTenants, ["tenant-a"], "stored authorizedTenants");
        same(row.revokedAt, null, "stored revokedAt");
        same(row.ip, "203.0.113.7", "stored ip");
        same(row.userAgent, "contract-suite/1.0", "stored userAgent");
        sameInstant(row.expiresAt, pair.refreshExpiresAt, "stored expiresAt");
        same(
          await refreshTokens.hasActiveInFamily(row.family),
          true,
          "hasActiveInFamily after login",
        );

        await rejectsWithCode(
          service.login(email, "wrong password"),
          "INVALID_CREDENTIALS",
          "wrong password",
        );
        await rejectsWithCode(
          service.signup({ email, password, tenantId: "tenant-a" }),
          "EMAIL_TAKEN",
          "second signup with the same email",
        );
      },
    ),

    check(
      "auth service: refresh rotates the token within its session and family",
      async () => {
        const { service, refreshTokens, email } = await setup();
        const first = await service.login(email, password);
        const before = await stored(
          refreshTokens,
          first.refreshToken,
          "before rotation",
        );

        const second = await service.refresh(first.refreshToken);

        assert.ok(
          second.refreshToken !== first.refreshToken,
          "refresh must issue a new refresh token",
        );
        const old = await stored(
          refreshTokens,
          first.refreshToken,
          "old token after rotation",
        );
        isDate(old.revokedAt, "revokedAt of the rotated token");
        const successor = await stored(
          refreshTokens,
          second.refreshToken,
          "successor",
        );
        same(successor.revokedAt, null, "successor revokedAt");
        same(successor.family, before.family, "successor family");
        same(successor.sessionId, before.sessionId, "successor sessionId");
        same(
          await refreshTokens.hasActiveInFamily(before.family),
          true,
          "hasActiveInFamily after rotation",
        );

        // The successor keeps rotating.
        const third = await service.refresh(second.refreshToken);
        const chained = await stored(
          refreshTokens,
          third.refreshToken,
          "second successor",
        );
        same(chained.family, before.family, "second successor family");

        await rejectsWithCode(
          service.refresh("not-a-token"),
          "INVALID_REFRESH",
          "unknown refresh token",
        );
      },
    ),

    check(
      "auth service: reuse right after a rotation is a benign race and keeps the session",
      async () => {
        const { service, refreshTokens, email } = await setup();
        const first = await service.login(email, password);
        const second = await service.refresh(first.refreshToken);

        // Rotated a moment ago and a live successor exists: the grace applies.
        const sibling = await service.refresh(first.refreshToken);

        const a = await stored(refreshTokens, second.refreshToken, "successor");
        const b = await stored(refreshTokens, sibling.refreshToken, "sibling");
        same(a.revokedAt, null, "successor revokedAt after the benign reuse");
        same(b.revokedAt, null, "sibling revokedAt");
        same(b.family, a.family, "sibling family");
        same(b.sessionId, a.sessionId, "sibling sessionId");
      },
    ),

    check(
      `auth service: ${concurrency} concurrent refreshes of one token leave a consistent session`,
      async () => {
        const { service, refreshTokens, email } = await setup();
        const first = await service.login(email, password);
        const origin = await stored(refreshTokens, first.refreshToken, "login");

        const results = await Promise.allSettled(
          Array.from({ length: concurrency }, () =>
            service.refresh(first.refreshToken),
          ),
        );

        const pairs: TokenPair[] = [];
        for (const result of results) {
          if (result.status === "fulfilled") {
            pairs.push(result.value);
            continue;
          }
          // A caller that reads the token between the winner's revoke and the
          // winner's insert sees a family with no live token, which the service
          // answers with REUSED_REFRESH. No other failure is acceptable.
          const reason: unknown = result.reason;
          assert.ok(
            reason instanceof AuthError && reason.code === "REUSED_REFRESH",
            `a concurrent refresh failed with ${fmt(reason)}`,
          );
        }
        assert.ok(
          pairs.length >= 1,
          "at least one concurrent refresh must win the rotation",
        );
        const raws = new Set(pairs.map((p) => p.refreshToken));
        same(
          raws.size,
          pairs.length,
          "number of distinct refresh tokens issued",
        );

        const old = await stored(
          refreshTokens,
          first.refreshToken,
          "original token after the burst",
        );
        isDate(old.revokedAt, "revokedAt of the original token");
        for (const pair of pairs) {
          const row = await stored(
            refreshTokens,
            pair.refreshToken,
            "token minted in the burst",
          );
          same(
            row.family,
            origin.family,
            "family of a token minted in the burst",
          );
          same(
            row.sessionId,
            origin.sessionId,
            "sessionId of a token minted in the burst",
          );
        }

        // Logging out with any one of them ends the whole session.
        const [any, ...rest] = pairs;
        await service.revokeSession(present(any, "a minted pair").refreshToken);
        same(
          await refreshTokens.hasActiveInFamily(origin.family),
          false,
          "hasActiveInFamily after logout",
        );
        for (const pair of rest) {
          await rejectsWithCode(
            service.refresh(pair.refreshToken),
            "REUSED_REFRESH",
            "sibling after logout",
          );
        }
      },
    ),

    check(
      "auth service: after a family revoke no token of the session is accepted, even inside the grace window",
      async () => {
        const { service, refreshTokens, email } = await setup();
        const first = await service.login(email, password);
        const second = await service.refresh(first.refreshToken);
        const family = (
          await stored(refreshTokens, second.refreshToken, "successor")
        ).family;

        await service.revokeSession(second.refreshToken);

        same(
          await refreshTokens.hasActiveInFamily(family),
          false,
          "hasActiveInFamily after logout",
        );
        await rejectsWithCode(
          service.refresh(first.refreshToken),
          "REUSED_REFRESH",
          "rotated token after logout",
        );
        await rejectsWithCode(
          service.refresh(second.refreshToken),
          "REUSED_REFRESH",
          "live token after logout",
        );
        // A new login starts a new, unaffected family.
        const again = await service.login(email, password);
        await service.refresh(again.refreshToken);
      },
    ),

    check(
      "auth service: reuse of a token revoked longer ago than the grace window revokes the family",
      async () => {
        const { service, refreshTokens, user } = await setup();
        const family = `fam_${tag()}`;
        const stale = await plant(refreshTokens, user, {
          family,
          revokedAt: new Date(Date.now() - 2 * REFRESH_REUSE_GRACE_MS),
        });
        const successor = await plant(refreshTokens, user, { family });
        const row = await stored(refreshTokens, stale, "planted stale token");
        assert.ok(
          Date.now() - present(row.revokedAt, "planted revokedAt").getTime() >
            REFRESH_REUSE_GRACE_MS,
          "insert must store the revokedAt it is given",
        );

        await rejectsWithCode(
          service.refresh(stale),
          "REUSED_REFRESH",
          "stale reuse",
        );

        same(
          await refreshTokens.hasActiveInFamily(family),
          false,
          "hasActiveInFamily after the theft response",
        );
        await rejectsWithCode(
          service.refresh(successor),
          "REUSED_REFRESH",
          "successor after the theft response",
        );
      },
    ),

    check(
      "auth service: an expired token is refused and never revives a session",
      async () => {
        const { service, refreshTokens, user } = await setup();
        const expired = await plant(refreshTokens, user, {
          expiresAt: new Date(Date.now() - HOUR_MS),
        });
        await rejectsWithCode(
          service.refresh(expired),
          "EXPIRED_REFRESH",
          "expired, unrevoked token",
        );

        // Freshly revoked but expired, with a live sibling: expiry defeats the grace.
        const family = `fam_${tag()}`;
        const expiredAndRevoked = await plant(refreshTokens, user, {
          family,
          revokedAt: new Date(),
          expiresAt: new Date(Date.now() - HOUR_MS),
        });
        await plant(refreshTokens, user, { family });
        await rejectsWithCode(
          service.refresh(expiredAndRevoked),
          "REUSED_REFRESH",
          "expired, revoked token",
        );
        same(
          await refreshTokens.hasActiveInFamily(family),
          false,
          "hasActiveInFamily after the theft response",
        );
      },
    ),

    check(
      "auth service: suspension ends the session and blocks login until reactivation",
      async () => {
        const { service, users, refreshTokens, email, user } = await setup();
        const first = await service.login(email, password);
        const second = await service.refresh(first.refreshToken);
        const family = (
          await stored(refreshTokens, second.refreshToken, "successor")
        ).family;

        await users.updateStatus(user.id, "suspended");

        await rejectsWithCode(
          service.refresh(second.refreshToken),
          "ACCOUNT_SUSPENDED",
          "refresh while suspended",
        );
        same(
          await refreshTokens.hasActiveInFamily(family),
          false,
          "hasActiveInFamily after a suspended refresh",
        );
        await rejectsWithCode(
          service.login(email, password),
          "ACCOUNT_SUSPENDED",
          "login while suspended",
        );
        await rejectsWithCode(
          service.loginExternal({ email }),
          "ACCOUNT_SUSPENDED",
          "external login while suspended",
        );

        await users.updateStatus(user.id, "active");

        // The old session stays dead; only a new login works.
        await rejectsWithCode(
          service.refresh(second.refreshToken),
          "REUSED_REFRESH",
          "old token after reactivation",
        );
        const again = await service.login(email, password);
        await service.refresh(again.refreshToken);
      },
    ),

    check(
      "auth service: the first-admin bootstrap succeeds exactly once",
      async () => {
        const stores = await makeStores();
        const service = new AuthService({
          jwtSecret: randomBytes(32),
          ...stores,
        });
        const admin = await service.provisionFirstAdmin({
          email: `admin-${tag()}@example.com`,
          password,
        });
        same(admin.role, "platform_admin", "first admin role");
        same(admin.authorizedTenants, ["*"], "first admin authorizedTenants");
        await rejectsWithCode(
          service.provisionFirstAdmin({
            email: `admin-${tag()}@example.com`,
            password,
          }),
          "BOOTSTRAP_NOT_ALLOWED",
          "second bootstrap",
        );
      },
    ),
  ];
}
