import { Schema } from "effect";

export const Attempt = Schema.Struct({
  key: Schema.String,
  outcome: Schema.String,
});
export type Attempt = typeof Attempt.Type;

/** A single provider call failed. Carries the raw cause for classification. */
export class ProviderCallError extends Schema.TaggedError<ProviderCallError>()("ProviderCallError", {
  key: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/** Every entry of a chain was skipped or failed. */
export class ChainExhausted extends Schema.TaggedError<ChainExhausted>()("ChainExhausted", {
  label: Schema.String,
  attempts: Schema.Array(Attempt),
}) {
  override get message(): string {
    const detail = this.attempts.map((a) => `${a.key}: ${a.outcome}`).join("; ");
    return `No ${this.label} provider succeeded (${detail || "no providers configured"})`;
  }
}

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export class NotifyError extends Schema.TaggedError<NotifyError>()("NotifyError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export class OpportunityNotFound extends Schema.TaggedError<OpportunityNotFound>()("OpportunityNotFound", {
  id: Schema.String,
}) {
  override get message(): string {
    return "That opportunity no longer exists.";
  }
}
