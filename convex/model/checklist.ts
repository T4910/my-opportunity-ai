/**
 * The checklist: things to do that raise the chances across the opportunities
 * on file (see pipeline/checklist.ts). Pure rules: which opportunities count,
 * their refs for the model, each task's do-by date, and how a new run merges
 * with what is already on the list.
 */
import type { Doc, Id } from "../_generated/dataModel";
import { textKey } from "./review";
import type { ChecklistOutput } from "./schemas";
import { parseDeadline } from "./text";

export type ChecklistItem = Doc<"checklist">;
export type ChecklistKind = ChecklistItem["kind"];

/** Opportunities the reviewer plans around: still open to the owner, not applied for or dropped. */
export const CHECKLIST_STATUSES = ["assessed", "researched", "preparing", "later"] as const;

/** Most opportunities sent to the model in one run, best first. */
export const CHECKLIST_MAX_OPPORTUNITIES = 40;
export const CHECKLIST_MAX_ITEMS = 12;

/** A run older than this without a result is treated as dead. */
export const STALE_CHECKLIST_MS = 10 * 60_000;

const VERDICT_RANK: Record<string, number> = { strong: 0, possible: 1, unlikely: 2, ineligible: 3 };
const UNSCORED = 2.5;

type Candidate = {
  _id: Id<"opportunities">;
  verdict: string | null;
  score: number | null;
  deadline: number | null;
  nextDeadline: number | null;
};

/** The deadline that matters: the current one while it's ahead, else the next cycle's if known and ahead. */
export function targetDeadline(o: Pick<Candidate, "deadline" | "nextDeadline">, now: number): number | null {
  if (o.deadline !== null && o.deadline >= now) return o.deadline;
  if (o.nextDeadline !== null && o.nextDeadline >= now) return o.nextDeadline;
  return null;
}

/** Best chances first, then the soonest deadline; capped so the prompt stays small. */
export function pickForChecklist<T extends Candidate>(rows: ReadonlyArray<T>, now: number): Array<T> {
  const rank = (o: Candidate) => (o.verdict === null ? UNSCORED : (VERDICT_RANK[o.verdict] ?? UNSCORED));
  const due = (o: Candidate) => targetDeadline(o, now) ?? Number.MAX_SAFE_INTEGER;
  return [...rows]
    .sort((a, b) => rank(a) - rank(b) || due(a) - due(b) || (b.score ?? 0) - (a.score ?? 0))
    .slice(0, CHECKLIST_MAX_OPPORTUNITIES);
}

export const refOf = (index: number) => `o${index + 1}`;

export type SuggestedItem = {
  task: string;
  detail: string;
  kind: ChecklistKind;
  priority: "high" | "medium" | "low";
  helps: Array<Id<"opportunities">>;
  via: Id<"opportunities"> | null;
  doBy: number | null;
  doByText: string;
};

/**
 * Turns the model's list into items: refs become ids (unknown refs are
 * dropped, and so is an item left helping nothing), duplicates are merged, and
 * the do-by date is never after the earliest deadline the task helps with nor
 * in the past.
 */
export function finalizeChecklist(
  output: ChecklistOutput,
  refs: ReadonlyMap<string, { id: Id<"opportunities">; deadline: number | null }>,
  now: number,
): Array<SuggestedItem> {
  const lookup = (ref: string | null) => (ref ? refs.get(ref.trim().toLowerCase()) : undefined);
  const items: Array<SuggestedItem> = [];
  const seen = new Set<string>();
  for (const raw of output.items) {
    const task = raw.task.trim();
    const key = textKey(task);
    if (!task || seen.has(key)) continue;
    const via = lookup(raw.via);
    const helped = [...new Map(raw.helps.flatMap((r) => lookup(r) ?? []).map((o) => [o.id, o])).values()].filter(
      (o) => o.id !== via?.id,
    );
    if (helped.length === 0) continue;
    seen.add(key);
    const earliest = helped
      .flatMap((o) => (o.deadline !== null && o.deadline >= now ? [o.deadline] : []))
      .reduce<number | null>((min, d) => (min === null || d < min ? d : min), null);
    const suggested = parseDeadline(raw.doBy);
    const doBy =
      suggested !== null && suggested >= now
        ? earliest !== null
          ? Math.min(suggested, earliest)
          : suggested
        : earliest;
    items.push({
      task,
      detail: raw.detail.trim(),
      kind: raw.kind,
      priority: raw.priority,
      helps: helped.map((o) => o.id),
      via: via?.id ?? null,
      doBy,
      doByText: raw.doByText.trim(),
    });
    if (items.length >= CHECKLIST_MAX_ITEMS) break;
  }
  return items;
}

export type ChecklistMerge = {
  insert: Array<SuggestedItem>;
  update: Array<{ id: Id<"checklist">; item: SuggestedItem }>;
  remove: Array<Id<"checklist">>;
};

/**
 * A new run against the list: the reviewer's open items are replaced (kept in
 * place when suggested again, removed when not). Done, dismissed and the
 * owner's own items are never touched, and a suggestion matching one of them
 * is dropped.
 */
export function mergeChecklist(
  existing: ReadonlyArray<Pick<ChecklistItem, "_id" | "key" | "source" | "status">>,
  suggested: ReadonlyArray<SuggestedItem>,
): ChecklistMerge {
  const byKey = new Map(existing.map((e) => [e.key, e]));
  const merge: ChecklistMerge = { insert: [], update: [], remove: [] };
  const kept = new Set<Id<"checklist">>();
  for (const item of suggested) {
    const match = byKey.get(textKey(item.task));
    if (!match) merge.insert.push(item);
    else if (match.source === "reviewer" && match.status === "open") {
      merge.update.push({ id: match._id, item });
      kept.add(match._id);
    }
  }
  for (const e of existing) {
    if (e.source === "reviewer" && e.status === "open" && !kept.has(e._id)) merge.remove.push(e._id);
  }
  return merge;
}

export function checklistRunning(
  state: { startedAt: number | null; finishedAt: number | null } | null,
  now: number,
): boolean {
  const started = state?.startedAt ?? null;
  return started !== null && started > (state?.finishedAt ?? 0) && now - started < STALE_CHECKLIST_MS;
}

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 } as const;

/** Open items: soonest do-by first (undated last), then priority. */
export function compareChecklist(
  a: Pick<ChecklistItem, "doBy" | "priority" | "updatedAt">,
  b: Pick<ChecklistItem, "doBy" | "priority" | "updatedAt">,
): number {
  const due = (x: { doBy: number | null }) => x.doBy ?? Number.MAX_SAFE_INTEGER;
  return due(a) - due(b) || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || b.updatedAt - a.updatedAt;
}
