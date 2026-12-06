import { Effect, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";
import type { Id } from "../_generated/dataModel";
import type { Candidate } from "../model/schemas";
import { StoreError } from "../services/errors";
import { Llm } from "../services/Llm";
import { Web } from "../services/Web";
import {
  LISTING_MAX_AGE_MS,
  MAX_SEEN_KEYS,
  PER_SOURCE_LIMIT,
  discoverFromSource,
  mergeSeen,
  pickNew,
  seenKey,
} from "./discovery";
import { IntakeRepo } from "./intake";

const NOW = Date.UTC(2026, 11, 5, 5);
const LISTING = "https://jobs.example.org/graduates";

const candidate = (title: string, deadlineIso: string | null = null): Candidate => ({
  title,
  organization: "Org",
  kind: "job",
  urls: [],
  applyEmail: null,
  deadlineText: "",
  deadlineIso,
  notes: "",
});

describe("pickNew", () => {
  it("skips seen and closed items and splits off the overflow", () => {
    const seen = [seenKey(candidate("Old role"))];
    const { fresh, overflow } = pickNew(
      [
        candidate("Old role"),
        candidate("Closed", "2026-11-01"),
        candidate("A"),
        candidate("A"),
        candidate("B", "2027-01-10"),
        candidate("C"),
      ],
      seen,
      NOW,
      2,
    );
    expect(fresh.map((c) => c.title)).toEqual(["A", "B"]);
    expect(overflow.map((c) => c.title)).toEqual(["C"]);
  });

  it("caps the seen list, newest first", () => {
    const old = Array.from({ length: MAX_SEEN_KEYS }, (_, i) => `k${i}`);
    const merged = mergeSeen(old, ["new"]);
    expect(merged).toHaveLength(MAX_SEEN_KEYS);
    expect(merged[0]).toBe("new");
  });
});

function memoryRepo() {
  const saved: Array<string> = [];
  const layer = Layer.succeed(
    IntakeRepo,
    IntakeRepo.of({
      profileContext: () => Effect.succeed({ compiled: "# Applicant profile\nWants: jobs in the UK", tracks: [] }),
      save: (draft) =>
        Effect.sync(() => {
          saved.push(draft.title);
          return `opp${saved.length}` as Id<"opportunities">;
        }),
      recordResearchFailure: () => Effect.succeed(true),
      findSeen: (cs) => Effect.succeed(cs.map(() => null)),
      attachIntake: () => Effect.void,
    }),
  );
  return { layer, saved };
}

describe("discoverFromSource", () => {
  it("researches only new items within the limit and keeps the overflow unseen", async () => {
    const found = ["A", "B", "C", "D", "E"].map((t) => candidate(t));
    const llm = Llm.scripted({ extract: [{ isOpportunity: true, candidates: found }] });
    const web = Web.fixtures({
      pages: { [LISTING]: { url: LISTING, title: "Jobs", text: "Graduate roles ".repeat(50), via: "fixture" } },
    });
    const repo = memoryRepo();
    const source = { url: LISTING, label: "Jobs", seenKeys: [seenKey(candidate("A"))] };

    const result = await Effect.runPromise(
      discoverFromSource(source, 10).pipe(Effect.provide(Layer.mergeAll(llm.layer, web.layer, repo.layer))),
    );

    // Research fails (no research replies scripted), so items are saved unscored.
    expect(repo.saved).toEqual(["B", "C", "D"].slice(0, PER_SOURCE_LIMIT));
    expect(result.remaining).toBe(1);
    expect(result.seenKeys).toContain(seenKey(candidate("B")));
    expect(result.seenKeys).not.toContain(seenKey(candidate("E")));
    expect(llm.calls[0]!.request.system).toContain("listing page");
    expect(result.attempted).toBe(PER_SOURCE_LIMIT);
    // Listings are re-read after 20 hours, not the usual 7-day cache.
    expect(web.log.fetchOptions[0]).toEqual({ url: LISTING, maxAgeMs: LISTING_MAX_AGE_MS });
  });

  it("does nothing when the page lists nothing relevant", async () => {
    const llm = Llm.scripted({ extract: [{ isOpportunity: false, candidates: [] }] });
    const web = Web.fixtures({ pages: { [LISTING]: { url: LISTING, title: "", text: "x".repeat(600), via: "f" } } });
    const repo = memoryRepo();
    const result = await Effect.runPromise(
      discoverFromSource({ url: LISTING, label: "", seenKeys: [] }, 5).pipe(
        Effect.provide(Layer.mergeAll(llm.layer, web.layer, repo.layer)),
      ),
    );
    expect(result.cards).toEqual([]);
    expect(repo.saved).toEqual([]);
  });
});

describe("discovery budget", () => {
  it("charges research attempts before research, even when saving then fails", async () => {
    const found = ["A", "B"].map((t) => candidate(t));
    const llm = Llm.scripted({ extract: [{ isOpportunity: true, candidates: found }] });
    const web = Web.fixtures({
      pages: { [LISTING]: { url: LISTING, title: "Jobs", text: "Graduate roles ".repeat(50), via: "fixture" } },
    });
    const failingRepo = Layer.succeed(
      IntakeRepo,
      IntakeRepo.of({
        profileContext: () => Effect.succeed({ compiled: "", tracks: [] }),
        save: () => Effect.fail(new StoreError({ message: "db down", cause: null })),
        recordResearchFailure: () => Effect.succeed(true),
        findSeen: (cs) => Effect.succeed(cs.map(() => null)),
        attachIntake: () => Effect.void,
      }),
    );
    let charged = 0;
    const exit = await Effect.runPromise(
      discoverFromSource({ url: LISTING, label: "Jobs", seenKeys: [] }, 6, (n) => void (charged += n)).pipe(
        Effect.provide(Layer.mergeAll(llm.layer, web.layer, failingRepo)),
        Effect.result,
      ),
    );
    expect(exit._tag).toBe("Failure");
    expect(charged).toBe(2);
  });
});
