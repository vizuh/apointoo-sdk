// tests/adapters/mongodb-driver-compat.test.ts: Tier 1 (no server needed).
//
// The Mongo adapters describe the driver with local structural types so the
// SDK type-checks when the optional `mongodb` dependency is absent. That also
// means nothing else in the suite compiles or runs against the real driver.
// This file closes that gap for whichever driver major is installed (the
// supported range is 6.13+ and 7.x):
//   - compile time: a real driver `Db` must be assignable to the `db` option
//     of both adapters (checked by `npm run typecheck`);
//   - run time: the `uri` path must load the real driver through the dynamic
//     import, construct a client and surface a connection failure cleanly.
import { createRequire } from "node:module";
import type { Db } from "mongodb";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  mongoEventLedger,
  type MongoEventLedgerOptions,
} from "../../src/adapters/ledger/mongodb.js";
import {
  mongoStateStore,
  type MongoStateStoreOptions,
} from "../../src/adapters/state/mongodb.js";
import { BookingError } from "../../src/core/errors.js";

const driver = createRequire(import.meta.url)("mongodb/package.json") as {
  version: string;
};
const driverMajor = Number(driver.version.split(".")[0]);

// Nothing listens on port 9 (discard); the short selection timeout keeps the
// failure fast instead of waiting for the driver's 30 s default.
const UNREACHABLE_URI =
  "mongodb://127.0.0.1:9/sdk_compat?serverSelectionTimeoutMS=300";

describe(`mongodb driver compatibility (installed: ${driver.version})`, () => {
  it("is a supported driver major", () => {
    expect([6, 7]).toContain(driverMajor);
  });

  it("accepts a real driver Db as the `db` option of both adapters", () => {
    expectTypeOf<Db>().toExtend<NonNullable<MongoEventLedgerOptions["db"]>>();
    expectTypeOf<Db>().toExtend<NonNullable<MongoStateStoreOptions["db"]>>();
  });

  it("ledger: loads the driver from a uri and reports an unreachable server", async () => {
    const ledger = mongoEventLedger({ uri: UNREACHABLE_URI });
    const health = await ledger.health();
    expect(health.ok).toBe(false);
    expect(health.name).toBe("mongodb");
    // A missing driver would surface as DEPENDENCY_UNAVAILABLE instead.
    expect(health.error).not.toMatch(/requires "mongodb"/);
  });

  it("state store: loads the driver from a uri and maps a connection failure", async () => {
    const store = mongoStateStore({ uri: UNREACHABLE_URI });
    const err = await store.get("sub-compat-0001").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BookingError);
    expect((err as BookingError).code).toBe("PERSISTENCE_FAILED");
  });
});
