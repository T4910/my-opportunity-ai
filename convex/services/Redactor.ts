/**
 * Removes the owner's sensitive values from text. Used at the two boundaries
 * where text leaves the app: every model request (Llm) and every Telegram
 * message (Notifier), so no pipeline can forget to redact.
 */
import { Context, Effect, Layer } from "effect";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { redactSensitive } from "../model/placeholders";
import { StoreError } from "./errors";

export class Redactor extends Context.Service<Redactor, { redact(text: string): Effect.Effect<string, StoreError> }>()(
  "opportunitist/services/Redactor",
) {
  static fromValues(values: Record<string, string>): Layer.Layer<Redactor> {
    return Layer.succeed(Redactor, Redactor.of({ redact: (text) => Effect.succeed(redactSensitive(text, values)) }));
  }

  /** Loads the values once per action, on first use. */
  static fromActionCtx(ctx: Pick<ActionCtx, "runQuery">): Layer.Layer<Redactor> {
    let values: Promise<Record<string, string>> | null = null;
    const load = (): Promise<Record<string, string>> => (values ??= ctx.runQuery(internal.vault.sensitiveValues, {}));
    return Layer.succeed(
      Redactor,
      Redactor.of({
        redact: (text) =>
          Effect.tryPromise({
            try: async () => redactSensitive(text, await load()),
            catch: (cause) => new StoreError({ message: "loading sensitive values failed", cause }),
          }),
      }),
    );
  }
}
