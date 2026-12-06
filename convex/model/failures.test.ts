import { describe, expect, it } from "vite-plus/test";
import { MAX_TRIES, RETRY_DELAYS_MS, nextRetryAt, triedKeys } from "./failures";

const MINUTE = 60_000;

describe("nextRetryAt", () => {
  it("waits longer after each failed try, then gives up", () => {
    expect(nextRetryAt({ now: 0, tries: 1, cooldownEnds: null })).toBe(RETRY_DELAYS_MS[0]);
    expect(nextRetryAt({ now: 0, tries: 2, cooldownEnds: null })).toBe(RETRY_DELAYS_MS[1]);
    expect(nextRetryAt({ now: 0, tries: MAX_TRIES - 1, cooldownEnds: null })).toBe(RETRY_DELAYS_MS.at(-1));
    expect(nextRetryAt({ now: 0, tries: MAX_TRIES, cooldownEnds: null })).toBeNull();
  });

  it("waits for the first provider to come off cooldown when all of them are cooling", () => {
    const quotaReset = 5 * 60 * MINUTE;
    expect(nextRetryAt({ now: 0, tries: 1, cooldownEnds: [quotaReset, quotaReset + 1] })).toBe(quotaReset + MINUTE);
    // A cooldown ending before the backoff doesn't bring the retry forward.
    expect(nextRetryAt({ now: 0, tries: 1, cooldownEnds: [MINUTE] })).toBe(RETRY_DELAYS_MS[0]);
  });
});

describe("triedKeys", () => {
  it("ignores providers that aren't configured", () => {
    expect(
      triedKeys([
        { key: "llm:openai:x", outcome: "not configured" },
        { key: "llm:gemini:y", outcome: "cooling down" },
        { key: "llm:groq:z", outcome: "tooLarge 413" },
      ]),
    ).toEqual(["llm:gemini:y", "llm:groq:z"]);
  });
});
