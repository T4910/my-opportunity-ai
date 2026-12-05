/**
 * Token usage reporting. When a `UsageSink` is in context, every model call
 * reports its tokens (and the provider's cost, when it gives one) there; the
 * chat uses this to show what a thread has cost.
 */
import { Context } from "effect";

export type UsageRecord = {
  /** "provider:model" */
  model: string;
  promptTokens: number;
  completionTokens: number;
  /** USD as reported by the provider (OpenRouter does); null when not reported. */
  cost: number | null;
};

export class UsageSink extends Context.Service<UsageSink, { record(usage: UsageRecord): void }>()(
  "opportunitist/services/UsageSink",
) {}
