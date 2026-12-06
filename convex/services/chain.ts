/**
 * The one fallback loop every swappable dependency uses (models, search,
 * scrapers): skip entries without credentials or on cooldown, try the rest in
 * order, put rate-limited entries on cooldown, count every call.
 */
import { Clock, Effect } from "effect";
import { classifyFailure, cooldownUntil } from "../model/providers";
import { ChainExhausted, type Attempt, ProviderCallError } from "./errors";
import { Store } from "./Store";

export type ChainStep<A> = {
  key: string;
  available: boolean;
  /** Fails with ProviderCallError; any other failure is treated the same way. */
  run: Effect.Effect<A, ProviderCallError>;
  /** Optional check of a successful result; returning a string rejects it. */
  reject?: (value: A) => string | null;
};

export const runChain = Effect.fn("runChain")(function* <A>(label: string, steps: ReadonlyArray<ChainStep<A>>) {
  const store = yield* Store;
  const now = yield* Clock.currentTimeMillis;
  const cooling = yield* store.activeCooldowns(
    steps.map((s) => s.key),
    now,
  );
  const attempts: Array<Attempt> = [];

  for (const step of steps) {
    if (!step.available) {
      attempts.push({ key: step.key, outcome: "not configured" });
      continue;
    }
    if (cooling.has(step.key)) {
      attempts.push({ key: step.key, outcome: "cooling down" });
      continue;
    }
    const result = yield* Effect.result(step.run);
    if (result._tag === "Success") {
      const rejection = step.reject?.(result.success) ?? null;
      if (rejection === null) {
        yield* store.recordUsage(step.key, true, null);
        return result.success;
      }
      yield* store.recordUsage(step.key, false, rejection, { label, kind: "rejected", status: null });
      attempts.push({ key: step.key, outcome: rejection });
      continue;
    }
    const failure = classifyFailure(result.failure.cause ?? result.failure);
    yield* store.recordUsage(step.key, false, failure.message, { label, kind: failure.kind, status: failure.status });
    const until = cooldownUntil(failure.kind, yield* Clock.currentTimeMillis, failure.retryAfterMs);
    if (until !== null) yield* store.setCooldown(step.key, until, `${failure.kind}: ${failure.message.slice(0, 200)}`);
    attempts.push({ key: step.key, outcome: `${failure.kind}${failure.status ? ` ${failure.status}` : ""}` });
    yield* Effect.logWarning(`${label}: ${step.key} failed (${failure.kind}) ${failure.message}`);
  }

  return yield* new ChainExhausted({ label, attempts });
});
