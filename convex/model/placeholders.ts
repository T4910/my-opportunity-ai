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

/**
 * Defence in depth: if a sensitive value somehow appears in text bound for a
 * model or Telegram, swap it back to its placeholder.
 */
export function redactSensitive(text: string, values: Record<string, string>): string {
  let out = text;
  for (const [name, value] of Object.entries(values)) {
    if (PUBLIC_PLACEHOLDERS.has(name) || name.endsWith("_name") || name.endsWith("_organization")) continue;
    if (value.trim().length < 4) continue;
    out = out.split(value).join(`{{${name}}}`);
  }
  return out;
}
