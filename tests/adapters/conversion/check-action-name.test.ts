// Tier 1 (unit, pure function): checkConversionActionName(), the
// non-throwing screen for conversion action names that come from outside
// the SDK (for example names fetched from an ads account).

import { describe, expect, it } from "vitest";
import {
  CONVERSION_ACTION_NAME_PATTERN,
  DEFAULT_CONVERSION_ACTION_ALLOWLIST,
  HEALTH_TERM_DENYLIST,
  checkConversionActionName,
  defineConversionAction,
  normalizeConversionActionName,
} from "../../../src/adapters/conversion/index.js";

describe("normalizeConversionActionName", () => {
  it.each([
    ["Booking Completed", "booking_completed"],
    ["BookingCompleted", "booking_completed"],
    ["bookingCompleted", "booking_completed"],
    ["booking-completed", "booking_completed"],
    ["  Lead Form - Submit (Website)  ", "lead_form_submit_website"],
    ["IVFBooked", "ivf_booked"],
    ["Estética Agendada", "estetica_agendada"],
    ["booking__completed_", "booking_completed"],
    ["!!!", ""],
  ])("normalises %j to %j", (input, expected) => {
    expect(normalizeConversionActionName(input)).toBe(expected);
  });
});

describe("checkConversionActionName: generic names pass", () => {
  it.each(DEFAULT_CONVERSION_ACTION_ALLOWLIST)(
    'accepts default allowlist name "%s"',
    (name) => {
      expect(checkConversionActionName(name)).toEqual({ ok: true });
    },
  );

  it.each([
    "Booking Completed",
    "Lead Form - Submit (Website)",
    "BookingConfirmed",
    "Purchase",
    "Phone call lead",
    "Qualified Lead v2",
    "Contact_Form_Submit",
  ])("accepts ad-platform style name %j", (name) => {
    expect(checkConversionActionName(name)).toEqual({ ok: true });
  });
});

describe("checkConversionActionName: health terms fail", () => {
  it.each([
    ["Botox consultation booked", "botox"],
    ["botox_booking", "botox"],
    ["BotoxBooked", "botox"],
    ["BOTOX-LEAD", "botox"],
    ["Booked: Botox!", "botox"],
    ["botox2024_lead", "botox"],
    ["dental_implant_consultation", "implant"],
    ["Dental Implants Lead", "implant"],
    ["Vaccines Booked", "vaccine"],
    ["Root Canal Booking", "root canal"],
    ["rootcanal_booking", "root canal"],
    ["Weight-Loss Signup", "weight loss"],
    ["WeightLoss Signup", "weight loss"],
    ["IVFBooked", "ivf"],
    ["Dermatology Lead", "dermatology"],
    ["Fisioterapia / Physiotherapy", "physiotherapy"],
  ])("rejects %j with term %j", (name, term) => {
    expect(checkConversionActionName(name)).toEqual({
      ok: false,
      reason: "health_term",
      term,
    });
  });

  it("reports the health term even when the pattern would also fail", () => {
    expect(checkConversionActionName("2024 Botox")).toEqual({
      ok: false,
      reason: "health_term",
      term: "botox",
    });
    expect(
      checkConversionActionName("Botox Lead", { pattern: "strict" }),
    ).toEqual({ ok: false, reason: "health_term", term: "botox" });
  });

  it("ships a denylist of lowercase, non-empty, unique terms", () => {
    expect(HEALTH_TERM_DENYLIST.length).toBeGreaterThan(0);
    for (const term of HEALTH_TERM_DENYLIST) {
      expect(term).toMatch(/^[a-z]+( [a-z]+)*$/);
    }
    expect(new Set(HEALTH_TERM_DENYLIST).size).toBe(
      HEALTH_TERM_DENYLIST.length,
    );
  });

  it("does not denylist anything in the default allowlist", () => {
    for (const name of DEFAULT_CONVERSION_ACTION_ALLOWLIST) {
      expect(checkConversionActionName(name, { pattern: "off" })).toEqual({
        ok: true,
      });
    }
  });
});

describe("checkConversionActionName: no substring false positives", () => {
  it.each([
    "Accidental Click Filter", // contains "dental"
    "Archive Download", // contains "hiv"
    "Painting Quote Lead", // contains "pain"
    "Standard Lead", // near "std"
    "Fulfillers Signup", // contains "filler"
    "Implantation Guide", // "implant" plus a non-plural suffix
  ])("accepts %j", (name) => {
    expect(checkConversionActionName(name)).toEqual({ ok: true });
  });

  it("does not match a multi-word term across unrelated tokens", () => {
    expect(checkConversionActionName("Root Booking Canal")).toEqual({
      ok: true,
    });
    expect(checkConversionActionName("Loss Weight")).toEqual({ ok: true });
  });
});

describe("checkConversionActionName: custom denylist", () => {
  it("extends the default list with extraTerms", () => {
    const opts = { extraTerms: ["Laser Peel", "ortho"] };
    expect(checkConversionActionName("LaserPeel Booked", opts)).toEqual({
      ok: false,
      reason: "health_term",
      term: "Laser Peel",
    });
    expect(checkConversionActionName("ortho_lead", opts)).toEqual({
      ok: false,
      reason: "health_term",
      term: "ortho",
    });
    // Defaults still apply.
    expect(checkConversionActionName("Botox Lead", opts)).toMatchObject({
      reason: "health_term",
      term: "botox",
    });
  });

  it("replaces the default list with denylist", () => {
    const opts = { denylist: ["widget"] };
    expect(checkConversionActionName("Botox Lead", opts)).toEqual({ ok: true });
    expect(checkConversionActionName("Widget Sold", opts)).toEqual({
      ok: false,
      reason: "health_term",
      term: "widget",
    });
  });

  it("combines denylist and extraTerms", () => {
    const opts = { denylist: ["widget"], extraTerms: ["gadget"] };
    expect(checkConversionActionName("Gadgets Sold", opts)).toMatchObject({
      term: "gadget",
    });
  });

  it("turns the term screen off with an empty denylist", () => {
    expect(checkConversionActionName("Botox Lead", { denylist: [] })).toEqual({
      ok: true,
    });
  });

  it("ignores blank custom terms", () => {
    expect(
      checkConversionActionName("Booking Completed", {
        denylist: ["", "  ", "--"],
      }),
    ).toEqual({ ok: true });
  });
});

describe("checkConversionActionName: pattern modes", () => {
  it("exports the same pattern defineConversionAction enforces", () => {
    expect(CONVERSION_ACTION_NAME_PATTERN.test("booking_completed")).toBe(true);
    expect(CONVERSION_ACTION_NAME_PATTERN.test("Booking Completed")).toBe(
      false,
    );
    expect(() =>
      defineConversionAction("Booking Completed", {
        allowlist: ["Booking Completed"],
      }),
    ).toThrow(/pattern/);
  });

  it('rejects empty and separator-only input as "empty"', () => {
    for (const name of ["", "   ", "---", "!!!"]) {
      expect(checkConversionActionName(name)).toEqual({
        ok: false,
        reason: "empty",
      });
    }
    expect(checkConversionActionName(undefined as unknown as string)).toEqual({
      ok: false,
      reason: "empty",
    });
    expect(checkConversionActionName(42 as unknown as string)).toEqual({
      ok: false,
      reason: "empty",
    });
  });

  it("normalized (default): rejects names the pattern cannot fit", () => {
    for (const name of ["ab", "2024 Leads", "x".repeat(51)]) {
      expect(checkConversionActionName(name)).toEqual({
        ok: false,
        reason: "pattern",
      });
    }
  });

  it("normalized (default): rejects scripts an ASCII denylist cannot screen", () => {
    expect(checkConversionActionName("予約 completed")).toEqual({
      ok: false,
      reason: "pattern",
    });
    // Accented Latin folds to ASCII and stays screenable.
    expect(checkConversionActionName("Reserva Concluída")).toEqual({
      ok: true,
    });
  });

  it("normalized (default): accepts everything strict accepts", () => {
    expect(checkConversionActionName("a__")).toEqual({ ok: true });
    expect(checkConversionActionName("a__", { pattern: "strict" })).toEqual({
      ok: true,
    });
  });

  it("strict: requires the raw name to match the pattern", () => {
    const opts = { pattern: "strict" as const };
    expect(checkConversionActionName("booking_completed", opts)).toEqual({
      ok: true,
    });
    expect(checkConversionActionName("Booking Completed", opts)).toEqual({
      ok: false,
      reason: "pattern",
    });
  });

  it("off: only the term screen runs", () => {
    const opts = { pattern: "off" as const };
    for (const name of ["2024 Leads", "ab", "予約", "x".repeat(200)]) {
      expect(checkConversionActionName(name, opts)).toEqual({ ok: true });
    }
    expect(checkConversionActionName("2024 Botox", opts)).toMatchObject({
      reason: "health_term",
    });
  });

  it("never throws and never mutates the shared pattern state", () => {
    for (let i = 0; i < 3; i++) {
      expect(checkConversionActionName("booking_completed")).toEqual({
        ok: true,
      });
    }
  });
});
