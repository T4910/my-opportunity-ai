/**
 * The checklist run: one model call on the `research` chain (Gemini's free
 * tier first) over every opportunity on file, no web calls. Written against
 * services only, so tests script it.
 */
import { Clock, Effect } from "effect";
import type { Id } from "../_generated/dataModel";
import { finalizeChecklist, refOf, type SuggestedItem } from "../model/checklist";
import { CHECKLIST_SYSTEM } from "../model/prompts";
import { ChecklistOutput } from "../model/schemas";
import { formatDate } from "../model/telegram";
import { truncate } from "../model/text";
import { Llm } from "../services/Llm";

export type ChecklistOpportunity = {
  id: Id<"opportunities">;
  title: string;
  organization: string;
  kind: string;
  status: string;
  verdict: string | null;
  score: number | null;
  /** The deadline that matters (model/checklist.ts targetDeadline), or null. */
  deadline: number | null;
  deadlineText: string;
  reasons: ReadonlyArray<string>;
  unmet: ReadonlyArray<string>;
  todos: ReadonlyArray<string>;
};

export type ChecklistContext = {
  profile: string;
  opportunities: ReadonlyArray<ChecklistOpportunity>;
  open: ReadonlyArray<string>;
  done: ReadonlyArray<string>;
  dismissed: ReadonlyArray<string>;
  /** The owner's own items. */
  own: ReadonlyArray<string>;
};

const line = (label: string, list: ReadonlyArray<string>) =>
  list.length ? `${label}: ${list.map((x) => truncate(x, 160)).join("; ")}` : "";

function prompt(context: ChecklistContext, now: number): string {
  const opportunities = context.opportunities.map((o, i) =>
    [
      `[${refOf(i)}] ${o.title} — ${o.organization} (${o.kind}, ${o.status})`,
      `Verdict: ${o.verdict ?? "not assessed"}${o.score !== null ? `, ${o.score}/100` : ""}. Deadline: ${
        o.deadline !== null ? formatDate(o.deadline) : o.deadlineText ? `unknown ("${o.deadlineText}")` : "unknown"
      }`,
      line("Why not higher", o.reasons.slice(0, 4)),
      line("Unmet requirements", o.unmet.slice(0, 6)),
      line("Its to-dos", o.todos.slice(0, 6)),
    ]
      .filter(Boolean)
      .join("\n"),
  );
  const list = (label: string, items: ReadonlyArray<string>) =>
    items.length ? `## ${label}\n${items.map((t) => `- ${t}`).join("\n")}` : "";
  return [
    context.profile || "# Applicant profile\n(The profile is empty.)",
    `Today: ${formatDate(now)}`,
    `# Opportunities\n\n${opportunities.join("\n\n")}`,
    "# The checklist now",
    list("Open (yours to keep or drop)", context.open),
    list("Added by the applicant (never repeat)", context.own),
    list("Done (never repeat)", context.done),
    list("Dismissed (never repeat)", context.dismissed),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const buildChecklist = Effect.fn("buildChecklist")(function* (context: ChecklistContext) {
  const now = yield* Clock.currentTimeMillis;
  if (context.opportunities.length === 0) return { summary: "", items: [] as Array<SuggestedItem> };
  const llm = yield* Llm;
  const output = yield* llm.structured("research", ChecklistOutput, {
    system: CHECKLIST_SYSTEM,
    messages: [{ role: "user", content: prompt(context, now) }],
  });
  const refs = new Map(context.opportunities.map((o, i) => [refOf(i), { id: o.id, deadline: o.deadline }]));
  return { summary: output.summary.trim(), items: finalizeChecklist(output, refs, now) };
});
