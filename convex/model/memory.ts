/**
 * Memory suggestions from the general chat: facts the model thinks are worth
 * saving to the vault. Nothing is saved until the user accepts it.
 *
 * Payloads arrive as JSON strings and are validated per kind here, both when
 * the suggestion is created (invalid ones are dropped) and when it is accepted.
 */
import { Schema } from "effect";
import type { Doc } from "../_generated/dataModel";
import type { Profile } from "./profile";

const Text = Schema.String;
const Year = Schema.NullOr(Schema.Int);

const StoryPayload = Schema.Struct({
  title: Text,
  prompt: Text,
  situation: Text,
  task: Text,
  action: Text,
  result: Text,
  tags: Schema.Array(Text),
});
const SkillPayload = Schema.Struct({ name: Text });
const TestPayload = Schema.Struct({
  name: Text,
  status: Schema.Literals(["taken", "planned", "none"]),
  score: Text,
  date: Text,
  expiry: Text,
});
const AwardPayload = Schema.Struct({ title: Text, year: Year, detail: Text });
const ExperiencePayload = Schema.Struct({ organization: Text, role: Text, start: Text, end: Text, summary: Text });
const NotePayload = Schema.Struct({ text: Text });

export type MemoryKind = Doc<"memorySuggestions">["kind"];

const PAYLOADS = {
  story: StoryPayload,
  skill: SkillPayload,
  test: TestPayload,
  award: AwardPayload,
  experience: ExperiencePayload,
  note: NotePayload,
} as const;

/** Shown to the model so it knows each payload's fields. */
export const MEMORY_FORMATS = `Memory payload JSON by kind:
- story: {"title","prompt","situation","task","action","result","tags":[...]} (a STAR story; prompt is the interview question it answers)
- skill: {"name"}
- test: {"name","status":"taken"|"planned"|"none","score","date","expiry"}
- award: {"title","year":number|null,"detail"}
- experience: {"organization","role","start","end","summary"}
- note: {"text"}`;

export type MemoryPayload =
  | { kind: "story"; value: typeof StoryPayload.Type }
  | { kind: "skill"; value: typeof SkillPayload.Type }
  | { kind: "test"; value: typeof TestPayload.Type }
  | { kind: "award"; value: typeof AwardPayload.Type }
  | { kind: "experience"; value: typeof ExperiencePayload.Type }
  | { kind: "note"; value: typeof NotePayload.Type };

export function parseMemoryPayload(kind: MemoryKind, payload: string): MemoryPayload | null {
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return null;
  }
  const decoded = Schema.decodeUnknownOption(PAYLOADS[kind] as Schema.Codec<unknown>)(json);
  return decoded._tag === "Some" ? ({ kind, value: decoded.value } as MemoryPayload) : null;
}

/**
 * The profile change for an accepted suggestion, or null when it adds nothing
 * (e.g. a skill already listed). Stories go to their own table instead.
 */
export function profilePatch(
  profile: Profile,
  memory: Exclude<MemoryPayload, { kind: "story" }>,
): Partial<Profile> | null {
  switch (memory.kind) {
    case "skill": {
      const name = memory.value.name.trim();
      if (!name || profile.skills.some((s) => s.toLowerCase() === name.toLowerCase())) return null;
      return { skills: [...profile.skills, name] };
    }
    case "test":
      return {
        tests: [
          ...profile.tests.filter((t) => t.name.toLowerCase() !== memory.value.name.toLowerCase()),
          { ...memory.value },
        ],
      };
    case "award":
      return { awards: [...profile.awards, { ...memory.value }] };
    case "experience":
      return { experience: [...profile.experience, { ...memory.value }] };
    case "note": {
      const text = memory.value.text.trim();
      if (!text || profile.summary.includes(text)) return null;
      return { summary: profile.summary ? `${profile.summary}\n\n${text}` : text };
    }
  }
}
