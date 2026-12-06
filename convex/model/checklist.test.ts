import { describe, expect, it } from "vite-plus/test";
import type { Id } from "../_generated/dataModel";
import { compareChecklist, finalizeChecklist, mergeChecklist, pickForChecklist, targetDeadline } from "./checklist";
import type { ChecklistOutput } from "./schemas";

const NOW = Date.UTC(2026, 11, 6, 12);
const DAY = 86_400_000;
const opp = (n: number) => `opp${n}` as Id<"opportunities">;
const item = (over: Partial<ChecklistOutput["items"][number]> = {}): ChecklistOutput["items"][number] => ({
  task: "Take IELTS, aim 7.5",
  detail: "Both UK masters ask for 7.0.",
  kind: "exam",
  helps: ["o1", "o2"],
  via: null,
  priority: "high",
  doBy: null,
  doByText: "",
  ...over,
});

describe("checklist rules", () => {
  it("plans around the current deadline, else the next cycle's, never a past one", () => {
    expect(targetDeadline({ deadline: NOW + DAY, nextDeadline: null }, NOW)).toBe(NOW + DAY);
    expect(targetDeadline({ deadline: NOW - DAY, nextDeadline: NOW + 300 * DAY }, NOW)).toBe(NOW + 300 * DAY);
    expect(targetDeadline({ deadline: NOW - DAY, nextDeadline: NOW - 2 * DAY }, NOW)).toBeNull();
  });

  it("sends the best chances first, ineligible last", () => {
    const rows = [
      { _id: opp(1), verdict: "ineligible", score: 10, deadline: NOW + DAY, nextDeadline: null },
      { _id: opp(2), verdict: "possible", score: 60, deadline: NOW + 90 * DAY, nextDeadline: null },
      { _id: opp(3), verdict: "strong", score: 80, deadline: null, nextDeadline: null },
      { _id: opp(4), verdict: "possible", score: 55, deadline: NOW + 10 * DAY, nextDeadline: null },
    ];
    expect(pickForChecklist(rows, NOW).map((r) => r._id)).toEqual([opp(3), opp(4), opp(2), opp(1)]);
  });

  it("maps refs, drops unknown ones, and finishes before the earliest deadline it helps", () => {
    const refs = new Map([
      ["o1", { id: opp(1), deadline: NOW + 60 * DAY }],
      ["o2", { id: opp(2), deadline: NOW + 30 * DAY }],
      ["o3", { id: opp(3), deadline: null }],
    ]);
    const output: ChecklistOutput = {
      summary: "IELTS unlocks both.",
      items: [
        // A do-by after the earliest deadline is pulled in to it.
        item({ helps: ["o1", "O2", "o9"], doBy: "2027-12-01" }),
        // Same task again: dropped.
        item({ task: "take ielts, aim 7.5." }),
        // Helps nothing known: dropped.
        item({ task: "Get a CFA", helps: ["o9"] }),
        // An earlier do-by stays; a listed conference is the step for another opportunity.
        item({ task: "Present at DLI", kind: "conference", helps: ["o1", "o3"], via: "o3", doBy: "2026-12-20" }),
        // A date in the past is ignored.
        item({ task: "Lead a project", kind: "leadership", helps: ["o3"], doBy: "2020-01-01" }),
      ],
    };
    const items = finalizeChecklist(output, refs, NOW);
    expect(items.map((i) => i.task)).toEqual(["Take IELTS, aim 7.5", "Present at DLI", "Lead a project"]);
    expect(items[0]).toMatchObject({ helps: [opp(1), opp(2)], doBy: NOW + 30 * DAY });
    // The step itself isn't listed as something it helps.
    expect(items[1]).toMatchObject({ helps: [opp(1)], via: opp(3) });
    expect(items[1]!.doBy).toBeLessThan(NOW + 30 * DAY);
    expect(items[2]!.doBy).toBeNull();
  });

  it("replaces the reviewer's open items and never touches done, dismissed or the owner's", () => {
    const existing = [
      {
        _id: "c1" as Id<"checklist">,
        key: "take ielts, aim 7.5",
        source: "reviewer" as const,
        status: "open" as const,
      },
      { _id: "c2" as Id<"checklist">, key: "get a cfa", source: "reviewer" as const, status: "open" as const },
      { _id: "c3" as Id<"checklist">, key: "lead a project", source: "reviewer" as const, status: "done" as const },
      { _id: "c4" as Id<"checklist">, key: "volunteer", source: "reviewer" as const, status: "dismissed" as const },
      { _id: "c5" as Id<"checklist">, key: "email prof ade", source: "owner" as const, status: "open" as const },
    ];
    const s = (task: string) => ({
      task,
      detail: "",
      kind: "other" as const,
      priority: "high" as const,
      helps: [opp(1)],
      via: null,
      doBy: null,
      doByText: "",
    });
    const merge = mergeChecklist(existing, [
      s("Take IELTS, aim 7.5"),
      s("Lead a project"),
      s("Volunteer"),
      s("Email Prof Ade"),
      s("Publish a paper"),
    ]);
    expect(merge.update.map((u) => u.id)).toEqual(["c1"]);
    expect(merge.insert.map((i) => i.task)).toEqual(["Publish a paper"]);
    expect(merge.remove).toEqual(["c2"]);
  });

  it("sorts by do-by date, undated last, then priority", () => {
    const rows = [
      { doBy: null, priority: "high" as const, updatedAt: 1 },
      { doBy: NOW + 5 * DAY, priority: "low" as const, updatedAt: 1 },
      { doBy: NOW + 5 * DAY, priority: "high" as const, updatedAt: 1 },
    ];
    expect([...rows].sort(compareChecklist)).toEqual([rows[2], rows[1], rows[0]]);
  });
});
