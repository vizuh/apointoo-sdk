// Tier 2 (unit) - consent provenance on the Consent Mode v2 vector.
//
// `jurisdiction` and `policyVersions` are optional additions to the consent
// vector. These tests pin the accepted and rejected inputs, the normalisation
// applied on parse, and that vectors without the new fields parse unchanged.

import { describe, it, expect } from "vitest";
import {
  CONSENT_POLICY_PURPOSES,
  bookingAttributionSchema,
  browserIdsSchema,
  consentJurisdictionSchema,
  consentPolicyVersionSchema,
  consentPolicyVersionsSchema,
  consentVectorSchema,
} from "../../src/core/schemas.js";
import * as sdk from "../../src/index.js";

const baseVector = {
  adStorage: "granted",
  analyticsStorage: "denied",
  adUserData: "granted",
  adPersonalization: "denied",
  capturedAt: "2026-07-15T12:00:00+00:00",
  source: "api",
} as const;

describe("consentJurisdictionSchema", () => {
  it.each(["US", "PT", "US-NY", "PT-11", "GB-ENG", "AU-A", "FR-75C"])(
    "accepts %s",
    (value) => {
      expect(consentJurisdictionSchema.parse(value)).toBe(value);
    },
  );

  it.each([
    ["us-ny", "US-NY"],
    ["  pt  ", "PT"],
    ["De", "DE"],
    [" br-sp", "BR-SP"],
  ])("normalises %j to %s", (input, expected) => {
    expect(consentJurisdictionSchema.parse(input)).toBe(expected);
  });

  it.each([
    "",
    "   ",
    "U",
    "USA",
    "XX", // well-formed but not an assigned country code
    "UK", // reserved, not officially assigned
    "US-",
    "US-NEWY", // subdivision longer than three characters
    "US_NY",
    "US NY",
    "US-N Y",
    "US-NY-1",
    "12",
    "New York",
  ])("rejects %j", (value) => {
    expect(consentJurisdictionSchema.safeParse(value).success).toBe(false);
  });

  it("rejects non-string input", () => {
    expect(consentJurisdictionSchema.safeParse(null).success).toBe(false);
    expect(consentJurisdictionSchema.safeParse(1).success).toBe(false);
  });
});

describe("consentPolicyVersionSchema", () => {
  it.each([
    "2026-11-01",
    "v3.2.0",
    "privacy_v2",
    "a",
    "7",
    "rev:12+build-4",
    "A".repeat(64),
  ])("accepts %s", (value) => {
    expect(consentPolicyVersionSchema.parse(value)).toBe(value);
  });

  it("trims surrounding whitespace", () => {
    expect(consentPolicyVersionSchema.parse("  v3.2.0 ")).toBe("v3.2.0");
  });

  it.each([
    "",
    "   ",
    "-leading-dash",
    ".leading-dot",
    "has space",
    "slash/not/allowed",
    "semi;colon",
    "A".repeat(65),
  ])("rejects %j", (value) => {
    expect(consentPolicyVersionSchema.safeParse(value).success).toBe(false);
  });
});

describe("consentPolicyVersionsSchema", () => {
  it("accepts every known purpose", () => {
    const all = Object.fromEntries(
      CONSENT_POLICY_PURPOSES.map((p) => [p, "2026-11-01"]),
    );
    expect(consentPolicyVersionsSchema.parse(all)).toEqual(all);
  });

  it("accepts an empty map and a partial map", () => {
    expect(consentPolicyVersionsSchema.parse({})).toEqual({});
    expect(consentPolicyVersionsSchema.parse({ privacy: " v1 " })).toEqual({
      privacy: "v1",
    });
  });

  it("rejects an unknown purpose", () => {
    expect(
      consentPolicyVersionsSchema.safeParse({
        privacy: "v1",
        pushMarketing: "v1",
      }).success,
    ).toBe(false);
  });

  it("rejects an invalid label and a null label", () => {
    expect(
      consentPolicyVersionsSchema.safeParse({ privacy: "not valid" }).success,
    ).toBe(false);
    expect(
      consentPolicyVersionsSchema.safeParse({ privacy: null }).success,
    ).toBe(false);
  });
});

describe("consentVectorSchema with provenance", () => {
  it("parses a vector without the new fields exactly as before", () => {
    const parsed = consentVectorSchema.parse(baseVector);
    expect(parsed).toEqual(baseVector);
    expect(Object.keys(parsed).sort()).toEqual(Object.keys(baseVector).sort());
    expect(parsed).not.toHaveProperty("jurisdiction");
    expect(parsed).not.toHaveProperty("policyVersions");
  });

  it("accepts and normalises jurisdiction and policyVersions", () => {
    const parsed = consentVectorSchema.parse({
      ...baseVector,
      jurisdiction: "us-ny",
      policyVersions: { privacy: "2026-11-01", smsMarketing: "v3.2.0" },
    });
    expect(parsed).toEqual({
      ...baseVector,
      jurisdiction: "US-NY",
      policyVersions: { privacy: "2026-11-01", smsMarketing: "v3.2.0" },
    });
  });

  it("accepts each new field on its own", () => {
    expect(
      consentVectorSchema.parse({ ...baseVector, jurisdiction: "PT" })
        .jurisdiction,
    ).toBe("PT");
    expect(
      consentVectorSchema.parse({
        ...baseVector,
        policyVersions: { privacy: "v1" },
      }).policyVersions,
    ).toEqual({ privacy: "v1" });
  });

  it("rejects an invalid jurisdiction, an unknown purpose and a null field", () => {
    expect(
      consentVectorSchema.safeParse({ ...baseVector, jurisdiction: "XX" })
        .success,
    ).toBe(false);
    expect(
      consentVectorSchema.safeParse({
        ...baseVector,
        policyVersions: { other: "v1" },
      }).success,
    ).toBe(false);
    expect(
      consentVectorSchema.safeParse({ ...baseVector, jurisdiction: null })
        .success,
    ).toBe(false);
  });

  it("still rejects unknown keys on the vector", () => {
    expect(
      consentVectorSchema.safeParse({ ...baseVector, region: "US" }).success,
    ).toBe(false);
  });

  it("flows through bookingAttributionSchema", () => {
    const parsed = bookingAttributionSchema.parse({
      gclid: "abc",
      consent: {
        ...baseVector,
        jurisdiction: "pt-11",
        policyVersions: { privacy: "v2" },
      },
    });
    expect(parsed.consent?.jurisdiction).toBe("PT-11");
    expect(parsed.consent?.policyVersions).toEqual({ privacy: "v2" });
  });

  it("is exported from the package root", () => {
    expect(sdk.consentJurisdictionSchema).toBe(consentJurisdictionSchema);
    expect(sdk.consentPolicyVersionSchema).toBe(consentPolicyVersionSchema);
    expect(sdk.consentPolicyVersionsSchema).toBe(consentPolicyVersionsSchema);
    expect(sdk.CONSENT_POLICY_PURPOSES).toBe(CONSENT_POLICY_PURPOSES);
  });
});

describe("browserIdsSchema", () => {
  it("accepts the LinkedIn li_gc cookie", () => {
    expect(browserIdsSchema.parse({ li_gc: " MTsyMTsxNzE2NjQwMDAw " })).toEqual(
      {
        li_gc: "MTsyMTsxNzE2NjQwMDAw",
      },
    );
  });

  it("parses existing browser ids unchanged and still rejects unknown keys", () => {
    const ids = {
      fbc: "fb.1.1.abc",
      fbp: "fb.1.2.def",
      ttp: "t",
      ga_client_id: "1.2",
    };
    expect(browserIdsSchema.parse(ids)).toEqual(ids);
    expect(browserIdsSchema.safeParse({ li_other: "x" }).success).toBe(false);
    expect(browserIdsSchema.safeParse({ li_gc: "x".repeat(513) }).success).toBe(
      false,
    );
  });
});
