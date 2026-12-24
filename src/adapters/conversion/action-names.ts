/**
 * Conversion action name allowlist + branded type (kit #14 HIPAA boundary).
 *
 * Conversion action names get logged to Google Ads attached to the gclid.
 * Google can join gclid back to identity. So a name like
 * `dental_implant_consultation` effectively transmits a health condition
 * even though the payload itself carries no PHI.
 *
 * Enforcement runs at two layers:
 *
 *   1. **Type layer (compile-time).** `ConversionUploadInput.conversionAction`
 *      is typed `ConversionActionName`, a branded string. Raw string literals
 *      are a type error at the `reportConversion()` call site.
 *
 *   2. **Validator layer (config-time).** The only way to construct a
 *      `ConversionActionName` is via `defineConversionAction()`, which
 *      checks the name against an allowlist and a strict pattern. By
 *      convention this runs once at startup — never in the request path —
 *      so a bad name fails the boot, not a live request.
 *
 * To use a name not in `DEFAULT_CONVERSION_ACTION_ALLOWLIST`, pass an
 * explicit `allowlist` option after a deliberate review.
 */

import { ConversionReporterError } from "./reporter.js";

// ── Default allowlist ──────────────────────────────────────────────────────
// Generic action labels. No condition, no service, no body part. Tenants
// can extend via the `allowlist` option but each addition is a deliberate
// decision (and should pass through code review).

export const DEFAULT_CONVERSION_ACTION_ALLOWLIST = [
  "booking_completed",
  "booking_confirmed",
  "appointment_completed",
  "appointment_confirmed",
  "appointment_scheduled",
  "reservation_completed",
  "reservation_confirmed",
  "consultation_scheduled",
  "lead_qualified",
  "lead_converted",
] as const;

export type DefaultConversionActionName =
  (typeof DEFAULT_CONVERSION_ACTION_ALLOWLIST)[number];

// ── Branded type ───────────────────────────────────────────────────────────

declare const __conversionActionBrand: unique symbol;

/**
 * A conversion action name that has been validated against an allowlist.
 * The only way to construct a value of this type is via
 * `defineConversionAction()` — raw strings are a compile error at the
 * `ConversionUploadInput.conversionAction` call site.
 */
export type ConversionActionName = string & {
  readonly [__conversionActionBrand]: true;
};

// ── Validator ──────────────────────────────────────────────────────────────

/**
 * The strict shape of an SDK-defined conversion action name: lowercase
 * letters, digits and underscores; starts with a letter; length 3-50.
 * `defineConversionAction()` and `checkConversionActionName()` share it.
 */
export const CONVERSION_ACTION_NAME_PATTERN = /^[a-z][a-z0-9_]{2,49}$/;

/**
 * Validate a conversion action name at config time and return a branded
 * `ConversionActionName`. Throws `ConversionReporterError('CONFIG_INVALID')`
 * on rejection — design intent is that this runs once at startup, never
 * in the request path.
 *
 * Rules:
 *   1. Pattern: lowercase letters, digits, underscores; starts with a
 *      letter; length 3-50. Defense-in-depth against punctuation tricks.
 *   2. Allowlist membership: either the default allowlist or a
 *      caller-supplied one.
 */
export function defineConversionAction(
  name: string,
  opts?: { allowlist?: readonly string[] },
): ConversionActionName {
  const allowlist = opts?.allowlist ?? DEFAULT_CONVERSION_ACTION_ALLOWLIST;

  if (typeof name !== "string" || name.length === 0) {
    throw new ConversionReporterError(
      "CONFIG_INVALID",
      "conversion action name must be a non-empty string",
    );
  }

  if (!CONVERSION_ACTION_NAME_PATTERN.test(name)) {
    throw new ConversionReporterError(
      "CONFIG_INVALID",
      `conversion action name '${name}' does not match the required pattern ` +
        `(lowercase letters, digits, underscores; 3-50 chars; starts with a letter)`,
    );
  }

  if (!allowlist.includes(name)) {
    throw new ConversionReporterError(
      "CONFIG_INVALID",
      `conversion action name '${name}' is not in the allowlist. ` +
        `Default allowlist: ${DEFAULT_CONVERSION_ACTION_ALLOWLIST.join(", ")}. ` +
        `Reason: action names get logged to Google Ads attached to the gclid; ` +
        `service-type or condition-revealing names create a HIPAA exposure ` +
        `even though the payload itself carries no PHI. To use a different ` +
        `name, pass it explicitly via the \`allowlist\` option after a ` +
        `deliberate review.`,
    );
  }

  return name as ConversionActionName;
}

// ── Screening externally sourced names ─────────────────────────────────────
// `defineConversionAction()` covers names the integrator chooses. Some
// products instead map events onto conversion actions that already exist in
// an ads account, so the name is authored by a third party and cannot be
// held to an allowlist. `checkConversionActionName()` screens those names
// without throwing, so the result can drive a form error or a review queue.

/**
 * Generic clinical vocabulary (procedures, conditions, specialties and
 * medication classes) that makes a conversion action name health-revealing.
 *
 * Deliberately conservative: English only, single specific terms, and no
 * generic words that also appear in the default allowlist or in ordinary
 * business names ("consultation", "appointment", "treatment", "clinic").
 *
 * This is a best-effort screen, not a compliance guarantee. It cannot know
 * brand names, abbreviations, misspellings, other languages or terms that
 * are only sensitive in context. Extend it with `extraTerms`, or replace it
 * with `denylist`, to fit the vocabulary of the accounts being screened,
 * and keep a human review step for names that matter.
 */
export const HEALTH_TERM_DENYLIST: readonly string[] = [
  // Procedures and treatments
  "abortion",
  "biopsy",
  "botox",
  "braces",
  "chemotherapy",
  "colonoscopy",
  "detox",
  "dialysis",
  "facelift",
  "filler",
  "hair removal",
  "hair transplant",
  "implant",
  "injectable",
  "ivf",
  "liposuction",
  "mammogram",
  "rehab",
  "rhinoplasty",
  "root canal",
  "surgery",
  "surgical",
  "therapy",
  "transplant",
  "ultrasound",
  "vaccination",
  "vaccine",
  "vasectomy",
  "weight loss",
  // Conditions and symptoms
  "acne",
  "addiction",
  "adhd",
  "allergy",
  "anxiety",
  "arthritis",
  "asthma",
  "autism",
  "cancer",
  "dementia",
  "depression",
  "diabetes",
  "eczema",
  "fertility",
  "hiv",
  "infertility",
  "menopause",
  "mental health",
  "migraine",
  "obesity",
  "pain",
  "pregnancy",
  "pregnant",
  "psoriasis",
  "std",
  "sti",
  // Specialties
  "cardiology",
  "chiropractic",
  "dental",
  "dentist",
  "dentistry",
  "dermatology",
  "gynecology",
  "neurology",
  "oncology",
  "orthodontic",
  "orthopedic",
  "pediatric",
  "physiotherapy",
  "podiatry",
  "psychiatry",
  "psychology",
  "psychotherapy",
  "urology",
  // Medication classes
  "antidepressant",
  "insulin",
  "opioid",
  "semaglutide",
  "testosterone",
];

/** Why `checkConversionActionName()` rejected a name. */
export type ConversionActionNameRejection =
  /** Not a string, or nothing left once separators are removed. */
  | "empty"
  /** Failed the pattern check selected by the `pattern` option. */
  | "pattern"
  /** Contains a denylisted term; see `term` on the result. */
  | "health_term";

export type ConversionActionNameCheck =
  | { ok: true }
  | { ok: false; reason: ConversionActionNameRejection; term?: string };

export interface CheckConversionActionNameOptions {
  /**
   * Replaces `HEALTH_TERM_DENYLIST` entirely. Pass `[]` to turn the term
   * screen off.
   */
  denylist?: readonly string[];
  /** Terms screened in addition to the active denylist. */
  extraTerms?: readonly string[];
  /**
   * How `CONVERSION_ACTION_NAME_PATTERN` applies:
   *
   *   - `'normalized'` (default): the pattern is tested against
   *     `normalizeConversionActionName(name)`, so ad-platform styles such
   *     as "Booking Completed" or "BookingCompleted" pass. A name that
   *     still contains non-ASCII letters or digits after accents are
   *     folded is rejected, because an ASCII denylist cannot screen it.
   *     Any name that passes `'strict'` also passes here.
   *   - `'strict'`: the raw name must match the pattern, exactly as
   *     `defineConversionAction()` requires.
   *   - `'off'`: only the term screen runs.
   */
  pattern?: "normalized" | "strict" | "off";
}

const COMBINING_MARKS = /\p{M}+/gu;
const NON_ASCII = /[^\p{ASCII}]/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

function foldAccents(value: string): string {
  return value.normalize("NFKD").replace(COMBINING_MARKS, "");
}

/**
 * Reduce a free-form conversion action name to lowercase snake_case so it
 * can be compared and screened: accents are folded ("Estética" becomes
 * "estetica"), camelCase and PascalCase are split, and every run of
 * characters other than ASCII letters and digits becomes one underscore.
 *
 * "Lead Form - Submit (Website)" becomes "lead_form_submit_website".
 */
export function normalizeConversionActionName(name: string): string {
  return foldAccents(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Tokens used for term matching; also splits letter/digit runs. */
function screeningTokens(value: string): string[] {
  const normalized = normalizeConversionActionName(value);
  if (normalized.length === 0) return [];
  return normalized
    .split("_")
    .flatMap((token) => token.match(/[a-z]+|[0-9]+/g) ?? []);
}

function tokenMatches(token: string, term: string): boolean {
  return token === term || token === `${term}s` || token === `${term}es`;
}

function findDeniedTerm(
  nameTokens: readonly string[],
  terms: readonly string[],
): string | undefined {
  for (const term of terms) {
    if (typeof term !== "string") continue;
    const termTokens = screeningTokens(term);
    if (termTokens.length === 0) continue;

    // A multi-word term also matches when written as one word.
    const joined = termTokens.join("");
    if (
      termTokens.length > 1 &&
      nameTokens.some((token) => tokenMatches(token, joined))
    ) {
      return term;
    }

    const last = termTokens.length - 1;
    for (let start = 0; start + last < nameTokens.length; start++) {
      const hit = termTokens.every((termToken, offset) => {
        const token = nameTokens[start + offset] as string;
        return offset === last
          ? tokenMatches(token, termToken)
          : token === termToken;
      });
      if (hit) return term;
    }
  }
  return undefined;
}

/**
 * Screen a conversion action name that was NOT chosen through
 * `defineConversionAction()`, for example one fetched from an ads account
 * so an operator can map events onto an existing action. Never throws and
 * never brands the name: it reports a verdict the caller can show or log.
 *
 * Checks, in order:
 *
 *   1. `empty`: not a string, or no letters or digits at all.
 *   2. `health_term`: a term from the denylist appears in the name. Both
 *      sides are normalised first (case, accents, separators, camelCase,
 *      letter/digit runs) and compared token by token, so "Botox Booked",
 *      "botox-booked" and "BotoxBooked2" all match "botox", while
 *      "accidental" does not match "dental". A trailing "s" or "es" on the
 *      name token still matches, and a multi-word term such as
 *      "weight loss" also matches "weightloss". `term` carries the
 *      denylist entry as supplied.
 *   3. `pattern`: see the `pattern` option. Runs last so a health term is
 *      always the reported reason when both apply.
 *
 * A denylist is a best-effort screen, not a compliance guarantee. `ok:
 * true` means no known term was found, not that the name is safe to send
 * to an ad platform. Names can reveal a service through brand names,
 * abbreviations, misspellings or other languages that no fixed list
 * covers, so pair this with human review where the outcome matters.
 */
export function checkConversionActionName(
  name: string,
  opts?: CheckConversionActionNameOptions,
): ConversionActionNameCheck {
  if (typeof name !== "string" || !LETTER_OR_DIGIT.test(name)) {
    return { ok: false, reason: "empty" };
  }

  const terms = [
    ...(opts?.denylist ?? HEALTH_TERM_DENYLIST),
    ...(opts?.extraTerms ?? []),
  ];
  const term = findDeniedTerm(screeningTokens(name), terms);
  if (term !== undefined) {
    return { ok: false, reason: "health_term", term };
  }

  const mode = opts?.pattern ?? "normalized";
  if (mode === "off") return { ok: true };

  if (CONVERSION_ACTION_NAME_PATTERN.test(name)) return { ok: true };
  if (mode === "strict") return { ok: false, reason: "pattern" };

  const folded = foldAccents(name);
  const screenable = ![...folded].some(
    (char) => NON_ASCII.test(char) && LETTER_OR_DIGIT.test(char),
  );
  if (
    screenable &&
    CONVERSION_ACTION_NAME_PATTERN.test(normalizeConversionActionName(name))
  ) {
    return { ok: true };
  }
  return { ok: false, reason: "pattern" };
}
