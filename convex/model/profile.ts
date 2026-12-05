/**
 * The compiled profile: the non-sensitive text sent to models.
 *
 * Sensitive fields (phone, date of birth, passport number, address, referee
 * contacts) are deliberately absent. Code that needs them in a final output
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

const line = (label: string, value: string | number | null | undefined) =>
  value === null || value === undefined || value === "" ? null : `${label}: ${value}`;

export function compileProfile(input: {
  profile: Profile;
  documents: ReadonlyArray<DocSummary>;
  stories?: ReadonlyArray<StorySummary>;
  sources?: ReadonlyArray<SourceSummary>;
}): string {
  const { profile: p, documents } = input;
  const parts: Array<string | null> = [
    "# Applicant profile",
    line("Name", p.fullName),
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
