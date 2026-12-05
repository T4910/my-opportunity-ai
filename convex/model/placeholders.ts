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

/**
 * A pattern for one stored value. Phone numbers match however they are
 * written: any separators, and `+234…` or `0…` for Nigerian numbers.
 */
function valuePattern(name: string, value: string): RegExp | null {
  const trimmed = value.trim();
  if (trimmed.length < 4) return null;
  if (name.endsWith("phone")) {
    const digits = trimmed.replace(/\D/g, "");
    if (digits.length < 7) return null;
    const variants = new Set([digits]);
    if (digits.startsWith("234")) variants.add(`0${digits.slice(3)}`);
    if (digits.startsWith("0")) variants.add(`234${digits.slice(1)}`);
    const spelled = [...variants].map((d) => d.split("").join("[\\s\\-().]*"));
    return new RegExp(`\\(?\\+?(?:${spelled.join("|")})`, "g");
  }
  return new RegExp(escapeRegExp(trimmed), "gi");
}

/** Phone-like runs of 10+ digits not already known, e.g. a number typed into the chat. */
const UNKNOWN_PHONE = /(?<![\w/=.-])\+?\d(?:[\s\-().]*\d){9,14}(?![\w/-])/g;
export const REDACTED_PHONE = "[phone number removed]";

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
  return out.replace(UNKNOWN_PHONE, (match) => (match.replace(/\D/g, "").length >= 10 ? REDACTED_PHONE : match));
}
