/**
 * Placeholders for sensitive vault values.
 *
 * Models never see these values. They write `{{phone}}` etc., and code fills
 * them in only in final outputs (Gmail drafts, the apply sheet and pre-filled
 * form URLs), never in Telegram messages or prompts.
 */
import type { Profile } from "./profile";

export type RefereeContact = { name: string; title: string; organization: string; email: string; phone: string };

export const PLACEHOLDER_HELP = `Placeholders (write them exactly; code fills them in later):
{{full_name}} {{email}} {{phone}} {{date_of_birth}} {{passport_number}} {{address}}
{{referee_1_name}} {{referee_1_email}} {{referee_1_phone}} {{referee_1_organization}} (and _2_, _3_ for more referees)`;

export function placeholderValues(profile: Profile, referees: ReadonlyArray<RefereeContact>): Record<string, string> {
  const values: Record<string, string> = {
    full_name: profile.fullName,
    email: profile.email,
    phone: profile.phone,
    date_of_birth: profile.dateOfBirth,
    passport_number: profile.passportNumber,
    address: profile.address,
  };
  referees.forEach((r, i) => {
    const n = i + 1;
    values[`referee_${n}_name`] = [r.title, r.name].filter(Boolean).join(" ");
    values[`referee_${n}_email`] = r.email;
    values[`referee_${n}_phone`] = r.phone;
    values[`referee_${n}_organization`] = r.organization;
  });
  return values;
}

const PLACEHOLDER = /\{\{\s*([a-z0-9_]+)\s*\}\}/gi;

/** Replace known placeholders; unknown or empty ones are kept and reported. */
export function fillPlaceholders(
  text: string,
  values: Record<string, string>,
): { text: string; missing: Array<string> } {
  const missing = new Set<string>();
  const filled = text.replace(PLACEHOLDER, (match, name: string) => {
    const value = values[name.toLowerCase()];
    if (value === undefined || value.trim() === "") {
      missing.add(name.toLowerCase());
      return match;
    }
    return value;
  });
  return { text: filled, missing: [...missing] };
}

const PUBLIC_PLACEHOLDERS = new Set(["full_name", "email"]);

/** True for placeholders whose values must never reach a model or Telegram. */
export function isSensitivePlaceholder(name: string): boolean {
  return !PUBLIC_PLACEHOLDERS.has(name) && !name.endsWith("_name") && !name.endsWith("_organization");
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Between the digits of a written phone number: up to three spaces, dashes, dots, slashes, brackets etc. */
const PHONE_GAP = "[^A-Za-z0-9\\n]{0,3}";

/**
 * A pattern for one stored value. Phone numbers match however they are
 * written: any separators, and `+234…`, `+234 (0)…` or `0…` for Nigerian numbers.
 */
function valuePattern(name: string, value: string): RegExp | null {
  const trimmed = value.trim();
  if (trimmed.length < 4) return null;
  if (name.endsWith("phone")) {
    const digits = trimmed.replace(/\D/g, "");
    if (digits.length < 7) return null;
    // "+234 (0) 801…" carries a trunk zero after the country code; drop it.
    const local = digits.startsWith("234")
      ? digits.slice(3).replace(/^0/, "")
      : digits.startsWith("0")
        ? digits.slice(1)
        : null;
    const variants = new Set([digits]);
    if (local) for (const prefix of ["0", "234", "2340"]) variants.add(prefix + local);
    const spelled = [...variants].map((d) => d.split("").join(PHONE_GAP));
    return new RegExp(`(?<!\\d)\\(?\\+?(?:${spelled.join("|")})(?!\\d)`, "g");
  }
  return new RegExp(escapeRegExp(trimmed), "gi");
}

/**
 * Whole numeric expressions that look like phone numbers once their
 * separators are ignored but are not: dates, times, year ranges, decimals and
 * amounts with thousands separators.
 */
const NOT_A_PHONE = new RegExp(
  `^(?:${[
    String.raw`\d{4}[-/.]\d{1,2}[-/.]\d{1,2}`, // 2027-03-01
    String.raw`\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}`, // 01/03/2027
    String.raw`\d{1,2}:\d{2}(?::\d{2})?`, // 23:59
    String.raw`(?:19|20)\d{2}[-–—/](?:19|20)?\d{2}`, // 2022-2026, 2026/27
    String.raw`\d{1,3}\.\d{1,2}`, // 4.50
    String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?`, // 1,500,000
  ].join("|")})$`,
);

/**
 * Phone-like runs of 10+ digits not already known, e.g. a number typed into
 * the chat. Separators include Unicode dashes; key/value punctuation before
 * the number ("phone=0801…") doesn't hide it. Links are skipped separately.
 */
const UNKNOWN_PHONE = /(?<![\w.])\+?\d(?:[\s\-‐‑‒–—―()./]*\d){9,14}(?!\w)/g;
/** Links keep their numeric ids (`/jobs/12345678901`, `?id=…`). */
const URL = /\b(?:https?:\/\/|www\.)\S+/gi;
export const REDACTED_PHONE = "[phone number removed]";

/**
 * The whole words a phone-like run touches, widened to word boundaries so a
 * time cut off at its colon ("23" of "23:59") is judged whole. Spaced ranges
 * ("2022 - 2026") are closed up first.
 */
function touchedWords(text: string, start: number, end: number): Array<string> {
  while (start > 0 && !/\s/.test(text[start - 1]!)) start--;
  while (end < text.length && !/\s/.test(text[end]!)) end++;
  return text
    .slice(start, end)
    .replace(/(\d)\s*([-–—/])\s*(\d)/g, "$1$2$3")
    .split(/\s+/)
    .map((word) => word.replace(/^\D+|\D+$/g, ""))
    .filter((word) => /\d/.test(word));
}

/**
 * Masks unknown phone numbers. A run is left alone only when every word it
 * touches is a whole date, time, range, decimal or amount; any other digits in
 * it ("06.12.34.56.78", "080 12.34.5678") get it masked.
 */
function maskUnknownPhones(text: string): string {
  // Links are cut out first and the text between them is masked on its own,
  // so a match can't start in a link ("…/2027") and carry a phone out of it.
  let out = "";
  let last = 0;
  for (const link of text.matchAll(URL)) {
    out += maskSpan(text.slice(last, link.index)) + link[0];
    last = link.index + link[0].length;
  }
  return out + maskSpan(text.slice(last));
}

function maskSpan(text: string): string {
  return text.replace(UNKNOWN_PHONE, (match, offset: number) => {
    if (match.replace(/\D/g, "").length < 10) return match;
    const words = touchedWords(text, offset, offset + match.length);
    return words.every((word) => NOT_A_PHONE.test(word)) ? match : REDACTED_PHONE;
  });
}

/**
 * Defence in depth at the model and Telegram boundaries: swaps stored
 * sensitive values back to their placeholders and masks other phone-like
 * numbers.
 */
export function redactSensitive(text: string, values: Record<string, string>): string {
  let out = text;
  for (const [name, value] of Object.entries(values)) {
    if (!isSensitivePlaceholder(name)) continue;
    const pattern = valuePattern(name, value);
    if (pattern) out = out.replace(pattern, `{{${name}}}`);
  }
  return maskUnknownPhones(out);
}
