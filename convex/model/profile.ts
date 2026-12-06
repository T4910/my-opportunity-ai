/**
 * The compiled profile: the non-sensitive text sent to models.
 *
 * Sensitive fields (phone, date of birth, passport number, address, referee
 * contacts) are deliberately absent. Age and birth year, derived from the date
 * of birth, are included: eligibility rules need them. Code that needs them in a final output
 * uses placeholders; see ./placeholders.ts.
 */
import type { Doc } from "../_generated/dataModel";

export type Profile = Omit<Doc<"profile">, "_id" | "_creationTime">;

export const SENSITIVE_PROFILE_FIELDS = ["phone", "dateOfBirth", "passportNumber", "address"] as const;

export function emptyProfile(): Profile {
  return {
    fullName: "",
    headline: "",
    summary: "",
    email: "",
    nationality: "",
    currentCountry: "",
    passportExpiry: "",
    phone: "",
    dateOfBirth: "",
    passportNumber: "",
    address: "",
    education: [],
    tests: [],
    experience: [],
    skills: [],
    publications: [],
    awards: [],
    nyscStatus: "",
    preferences: {
      countries: [],
      fields: [],
      kinds: [],
      fundedOnly: false,
      earliestStart: "",
      willingToRelocate: true,
    },
    links: { portfolio: "", blog: "", github: "", linkedin: "", scholar: "" },
    styleTraits: [],
  };
}

type DocSummary = Pick<Doc<"documents">, "kind" | "title" | "track" | "summary">;
type StorySummary = Pick<Doc<"stories">, "title" | "result" | "tags">;
type SourceSummary = Pick<Doc<"linkedSources">, "kind" | "url" | "summary">;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * Reads a date of birth however it was typed: "14/03/2001" (day first, as in
 * Nigeria, unless that can't be), "2001-03-14", "14 March 2001",
 * "March 14, 2001" or a bare "2001". Month and day are null when unknown.
 */
export function parseBirthDate(text: string): { year: number; month: number | null; day: number | null } | null {
  const t = text.trim().toLowerCase();
  const iso = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  const numeric = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (numeric) {
    const [a, b] = [Number(numeric[1]), Number(numeric[2])];
    const [day, month] = a > 12 || b <= 12 ? [a, b] : [b, a];
    return { year: Number(numeric[3]), month, day };
  }
  const year = t.match(/\b(19\d{2}|20\d{2})\b/);
  if (!year) return null;
  const monthIndex = MONTHS.findIndex((m) => t.includes(m));
  const day = t.replace(year[0], "").match(/\b(\d{1,2})(?:st|nd|rd|th)?\b/);
  return {
    year: Number(year[1]),
    month: monthIndex >= 0 ? monthIndex + 1 : null,
    day: monthIndex >= 0 && day ? Number(day[1]) : null,
  };
}

/**
 * "25 (born 2001)", or "24 or 25 (born 2001)" when only the year is known.
 * The full date of birth stays sensitive; age and birth year are what
 * eligibility rules ("under 30 on 1 January") need.
 */
export function ageLine(dateOfBirth: string, now: number): string | null {
  const born = parseBirthDate(dateOfBirth);
  if (!born) return null;
  const today = new Date(now);
  const years = today.getUTCFullYear() - born.year;
  if (years < 0 || years > 120) return null;
  if (born.month === null) return `${years - 1} or ${years} (born ${born.year})`;
  const month = today.getUTCMonth() + 1;
  const hadBirthday = month > born.month || (month === born.month && today.getUTCDate() >= (born.day ?? 1));
  return `${hadBirthday ? years : years - 1} (born ${born.year})`;
}

const line = (label: string, value: string | number | null | undefined) =>
  value === null || value === undefined || value === "" ? null : `${label}: ${value}`;

export function compileProfile(input: {
  profile: Profile;
  documents: ReadonlyArray<DocSummary>;
  stories?: ReadonlyArray<StorySummary>;
  sources?: ReadonlyArray<SourceSummary>;
  /** For the age line; defaults to now. */
  now?: number;
}): string {
  const { profile: p, documents } = input;
  const age = ageLine(p.dateOfBirth, input.now ?? Date.now());
  const parts: Array<string | null> = [
    "# Applicant profile",
    line("Name", p.fullName),
    line("Age", age),
    line("Headline", p.headline),
    line("Summary", p.summary),
    line("Nationality", p.nationality),
    line("Lives in", p.currentCountry),
    line("Passport valid until", p.passportExpiry),
    line("NYSC", p.nyscStatus),
  ];

  if (p.education.length) {
    parts.push("\n## Education");
    for (const e of p.education) {
      const gpa = e.cgpa !== null ? `, CGPA ${e.cgpa}${e.cgpaScale ? `/${e.cgpaScale}` : ""}` : "";
      const years = [e.startYear, e.endYear].filter((y) => y !== null).join("–");
      parts.push(
        `- ${e.degree} in ${e.field}, ${e.institution}${years ? ` (${years})` : ""}: ${e.classOfDegree}${gpa}`,
      );
    }
  }
  if (p.tests.length) {
    parts.push("\n## Tests");
    for (const t of p.tests) {
      parts.push(
        `- ${t.name}: ${t.status}${t.score ? `, score ${t.score}` : ""}${t.date ? `, ${t.date}` : ""}${t.expiry ? `, expires ${t.expiry}` : ""}`,
      );
    }
  }
  if (p.experience.length) {
    parts.push("\n## Experience");
    for (const x of p.experience)
      parts.push(`- ${x.role}, ${x.organization} (${x.start}–${x.end || "present"}): ${x.summary}`);
  }
  if (p.skills.length) parts.push(`\n## Skills\n${p.skills.join(", ")}`);
  if (p.publications.length) {
    parts.push("\n## Publications");
    for (const x of p.publications) parts.push(`- ${x.title}, ${x.venue}${x.year ? ` (${x.year})` : ""}`);
  }
  if (p.awards.length) {
    parts.push("\n## Awards");
    for (const a of p.awards)
      parts.push(`- ${a.title}${a.year ? ` (${a.year})` : ""}${a.detail ? `: ${a.detail}` : ""}`);
  }
  const prefs = p.preferences;
  parts.push(
    "\n## Preferences",
    line("Target countries", prefs.countries.join(", ")),
    line("Fields", prefs.fields.join(", ")),
    line("Kinds", prefs.kinds.join(", ")),
    `Funded only: ${prefs.fundedOnly ? "yes" : "no"}`,
    line("Earliest start", prefs.earliestStart),
    `Willing to relocate: ${prefs.willingToRelocate ? "yes" : "no"}`,
  );

  if (documents.length) {
    parts.push("\n## Documents on file");
    for (const d of documents) {
      parts.push(`- [${d.kind}${d.track ? `/${d.track}` : ""}] ${d.title}${d.summary ? `: ${d.summary}` : ""}`);
    }
  }
  if (input.sources?.length) {
    parts.push("\n## Linked sources");
    for (const s of input.sources) parts.push(`- ${s.kind} ${s.url}${s.summary ? `: ${s.summary}` : ""}`);
  }
  if (input.stories?.length) {
    parts.push("\n## Story bank (titles)");
    for (const s of input.stories) parts.push(`- ${s.title}${s.result ? ` → ${s.result}` : ""}`);
  }
  return parts.filter((x): x is string => x !== null).join("\n");
}

export function cvTracks(documents: ReadonlyArray<Pick<Doc<"documents">, "kind" | "track">>): Array<string> {
  const tracks = documents.filter((d) => d.kind === "cv" && d.track).map((d) => d.track as string);
  return [...new Set(tracks)];
}
