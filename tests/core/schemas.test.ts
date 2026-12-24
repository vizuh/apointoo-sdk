// tests/core/schemas.test.ts: pins the wire-validation contract of the zod
// schemas (accept/reject outcomes, parsed output, issue paths and messages).
import { describe, expect, it } from "vitest";
import {
  bookingAttributionSchema,
  bookingKitConfigSchema,
  bookingRequestInputSchema,
  emailSchema,
  phoneSchema,
  timeWindowSchema,
  touchSchema,
} from "../../src/core/schemas.js";
import { rescheduleBodySchema } from "../../src/server/lookups.js";

const validRequest = {
  serviceId: "svc-1",
  requestedDate: "2026-08-01",
  requestedTime: "10:00",
  name: "Test Patient",
  phone: "+15551234567",
};

const validConfig = {
  projectKey: "test-tenant",
  businessName: "Test Clinic",
  locale: "en",
  timezone: "UTC",
  services: [{ id: "svc-1", name: "Consultation" }],
  scheduling: {
    availableDays: [1],
    timeSlots: [{ label: "10:00", value: "10:00" }],
    minAdvanceDays: 0,
    maxAdvanceDays: 90,
  },
};

// Same projection the pipeline applies before returning INPUT_INVALID.
function issuesOf(
  schema: { safeParse: (v: unknown) => unknown },
  input: unknown,
) {
  const result = schema.safeParse(input) as {
    success: boolean;
    error?: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> };
  };
  if (result.success) return [];
  return result.error!.issues.map((i) => ({
    field: i.path.join(".") || "body",
    message: i.message,
  }));
}

describe("schemas: primitives", () => {
  it("trims and accepts a formatted E.164 phone, keeps the custom message on reject", () => {
    expect(phoneSchema.parse(" +1 (555) 123-4567 ")).toBe("+1 (555) 123-4567");
    expect(issuesOf(phoneSchema, "abc")).toEqual([
      {
        field: "body",
        message: "Phone must be E.164 (digits, optional leading +).",
      },
    ]);
  });

  it("trims and accepts an email, keeps the custom message on reject", () => {
    expect(emailSchema.parse(" a@b.co ")).toBe("a@b.co");
    expect(issuesOf(emailSchema, "a@b")).toEqual([
      { field: "body", message: "Invalid email." },
    ]);
  });

  it("reports both the strict-key issue and the refine issue on a time window", () => {
    expect(
      issuesOf(timeWindowSchema, { start: "10:00", end: "09:00", x: 1 }),
    ).toEqual([
      { field: "body", message: 'Unrecognized key: "x"' },
      { field: "body", message: "window.end must be after window.start" },
    ]);
    expect(issuesOf(timeWindowSchema, { start: "zz", end: "09:00" })).toEqual([
      { field: "start", message: "Time must be HH:MM (24h)" },
      { field: "body", message: "window.end must be after window.start" },
    ]);
  });
});

describe("schemas: strict objects", () => {
  it("rejects unknown keys at every level of the booking request", () => {
    expect(
      issuesOf(bookingRequestInputSchema, {
        ...validRequest,
        extra: 1,
        tracking: { zz: 1 },
        metadata: { a: 1 },
      }),
    ).toEqual([
      { field: "tracking", message: 'Unrecognized key: "zz"' },
      { field: "metadata", message: 'Unrecognized key: "a"' },
      { field: "body", message: 'Unrecognized key: "extra"' },
    ]);
  });

  it("lists every unknown key of one object in a single issue", () => {
    expect(issuesOf(touchSchema, { gclid: "a", nope: 1, also: 2 })).toEqual([
      { field: "body", message: 'Unrecognized keys: "nope", "also"' },
    ]);
  });

  it("rejects unknown keys on the reschedule body", () => {
    expect(
      rescheduleBodySchema.safeParse({
        newDate: "2026-08-01",
        newTime: "10:00",
      }).success,
    ).toBe(true);
    expect(
      issuesOf(rescheduleBodySchema, { newDate: "x", newTime: "y", z: 1 }),
    ).toEqual([
      { field: "newDate", message: "Date must be YYYY-MM-DD" },
      { field: "newTime", message: "Time must be HH:MM (24h)" },
      { field: "body", message: 'Unrecognized key: "z"' },
    ]);
  });
});

describe("schemas: booking request", () => {
  it("trims strings and keeps optional fields absent in the parsed output", () => {
    const parsed = bookingRequestInputSchema.parse({
      ...validRequest,
      name: "  Test Patient  ",
      message: " hi ",
      offerCode: " X ",
      email: undefined,
    });
    expect(parsed).toEqual({ ...validRequest, message: "hi", offerCode: "X" });
    expect(Object.keys(bookingRequestInputSchema.parse(validRequest))).toEqual(
      Object.keys(validRequest),
    );
  });

  it("rejects null for an optional field", () => {
    expect(
      issuesOf(bookingRequestInputSchema, { ...validRequest, email: null }),
    ).toEqual([
      {
        field: "email",
        message: "Invalid input: expected string, received null",
      },
    ]);
  });

  it("reports one issue per missing required field, in declaration order", () => {
    expect(issuesOf(bookingRequestInputSchema, {}).map((i) => i.field)).toEqual(
      ["serviceId", "requestedDate", "requestedTime", "name", "phone"],
    );
    expect(issuesOf(bookingRequestInputSchema, {})[0]).toEqual({
      field: "serviceId",
      message: "Invalid input: expected string, received undefined",
    });
  });

  it("rejects a non-object body", () => {
    for (const body of [null, [], "x"]) {
      expect(
        issuesOf(bookingRequestInputSchema, body).map((i) => i.field),
      ).toEqual(["body"]);
    }
  });

  it("applies length bounds after trimming", () => {
    expect(
      issuesOf(bookingRequestInputSchema, {
        ...validRequest,
        serviceId: "   ",
        name: "n".repeat(121),
        isNewPatient: "maybe",
      }),
    ).toEqual([
      {
        field: "serviceId",
        message: "Too small: expected string to have >=1 characters",
      },
      {
        field: "name",
        message: "Too big: expected string to have <=120 characters",
      },
      {
        field: "isNewPatient",
        message: 'Invalid option: expected one of "new"|"returning"',
      },
    ]);
  });
});

describe("schemas: capturedAt datetime grammar", () => {
  const accepts = (capturedAt: string) =>
    bookingAttributionSchema.safeParse({ capturedAt }).success;

  it("accepts RFC 3339 instants with Z or a colon-separated offset", () => {
    expect(accepts("2026-01-01T00:00:00Z")).toBe(true);
    expect(accepts("2026-01-01T00:00:00.123Z")).toBe(true);
    expect(accepts("2026-01-01T00:00:00.123456789Z")).toBe(true);
    expect(accepts("2026-01-01T00:00:00+02:00")).toBe(true);
    expect(accepts("2026-01-01T00:00:00-00:00")).toBe(true);
    expect(accepts(new Date().toISOString())).toBe(true);
  });

  it("rejects local times, impossible dates and non-RFC 3339 spellings", () => {
    expect(accepts("2026-01-01T00:00:00")).toBe(false);
    expect(accepts("2026-01-01")).toBe(false);
    expect(accepts("2026-02-30T00:00:00Z")).toBe(false);
    expect(accepts("2026-01-01T24:00:00Z")).toBe(false);
    expect(accepts("2026-01-01 00:00:00Z")).toBe(false);
    expect(accepts("2026-01-01t00:00:00z")).toBe(false);
    expect(accepts("2026-01-01T00:00:00+02")).toBe(false);
  });

  // zod 3 accepted these three; zod 4 follows RFC 3339 and rejects them.
  it("requires seconds and a well-formed hh:mm offset", () => {
    expect(accepts("2026-01-01T00:00Z")).toBe(false);
    expect(accepts("2026-01-01T00:00:00+0200")).toBe(false);
    expect(accepts("2026-01-01T00:00:00+99:99")).toBe(false);
  });
});

describe("schemas: kit config", () => {
  it("accepts a minimal config unchanged", () => {
    expect(bookingKitConfigSchema.parse(validConfig)).toEqual(validConfig);
  });

  it("reports nested issues with dotted paths", () => {
    const issues = issuesOf(bookingKitConfigSchema, {
      ...validConfig,
      services: [],
      scheduling: {
        ...validConfig.scheduling,
        availableDays: [7, 1.5],
        weeklySchedule: { mon: [{ start: "10:00", end: "09:00" }], zzz: [] },
        maxAdvanceDays: 0,
      },
    });
    expect(issues).toEqual([
      {
        field: "services",
        message: "Too small: expected array to have >=1 items",
      },
      {
        field: "scheduling.availableDays.0",
        message: "Too big: expected number to be <=6",
      },
      {
        field: "scheduling.availableDays.1",
        message: "Invalid input: expected int, received number",
      },
      {
        field: "scheduling.weeklySchedule.mon.0",
        message: "window.end must be after window.start",
      },
      {
        field: "scheduling.weeklySchedule",
        message: 'Unrecognized key: "zzz"',
      },
      {
        field: "scheduling.maxAdvanceDays",
        message: "Too small: expected number to be >=1",
      },
    ]);
  });

  it("rejects non-finite numbers", () => {
    const fields = issuesOf(bookingKitConfigSchema, {
      ...validConfig,
      scheduling: {
        ...validConfig.scheduling,
        minAdvanceDays: NaN,
        maxAdvanceDays: Infinity,
      },
    }).map((i) => i.field);
    expect(fields).toEqual([
      "scheduling.minAdvanceDays",
      "scheduling.maxAdvanceDays",
    ]);
  });
});
