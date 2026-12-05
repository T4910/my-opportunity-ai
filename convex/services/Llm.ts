/**
 * Model access.
 *
 * `LlmClient` makes one call to one `{provider, model}` through TanStack AI.
 * `Llm` is what the rest of the app uses: it walks the task's provider chain
 * (see model/providers.ts) with `runChain`, so a 429 on one free tier falls
 * through to the next.
 */
import { chat, type ContentPart, type ModelMessage } from "@tanstack/ai";
import { createAnthropicChat } from "@tanstack/ai-anthropic";
import { createGeminiChat } from "@tanstack/ai-gemini";
import { createGroqText } from "@tanstack/ai-groq";
import { createOpenaiChat } from "@tanstack/ai-openai";
import { createOpenRouterText } from "@tanstack/ai-openrouter";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { optionalEnv } from "../lib/env";
import { PROVIDER_KEY_ENV, llmKey, type ChainEntry, type LlmTask, type ProviderName } from "../model/providers";
import { forLlm } from "../model/schemas";
import { runChain } from "./chain";
import { ChainExhausted, ProviderCallError, type StoreError } from "./errors";
import { Redactor } from "./Redactor";
import { Store } from "./Store";
import { UsageSink, type UsageRecord } from "./Usage";

export type LlmMessage = { role: "user" | "assistant"; content: string | Array<ContentPart> };

export type LlmRequest = {
  system: string;
  messages: ReadonlyArray<LlmMessage>;
  /** A Standard Schema with JSON Schema support; see `forLlm`. */
  outputSchema?: ReturnType<typeof forLlm>;
  /** Set by `Llm` when a `UsageSink` is in context; called once per model iteration that reports usage. */
  onUsage?: (usage: UsageRecord) => void;
};

export class LlmClient extends Context.Service<
  LlmClient,
  {
    isConfigured(provider: ProviderName): boolean;
    call(entry: ChainEntry, request: LlmRequest): Effect.Effect<unknown, ProviderCallError>;
  }
>()("opportunitist/services/LlmClient") {
  static readonly live = Layer.sync(LlmClient, () => {
    const key = (provider: ProviderName) => optionalEnv(PROVIDER_KEY_ENV[provider]);

    // Models are configured at runtime from the DB, so the adapters' literal
    // model unions cannot be checked statically; the provider validates them.
    const adapterFor = (entry: ChainEntry, apiKey: string) => {
      const model = entry.model as never;
      switch (entry.provider) {
        case "gemini":
          return createGeminiChat(model, apiKey);
        case "groq":
          return createGroqText(model, apiKey);
        case "openrouter":
          return createOpenRouterText(model, apiKey);
        case "openai":
          return createOpenaiChat(model, apiKey);
        case "anthropic":
          return createAnthropicChat(model, apiKey);
      }
    };

    return LlmClient.of({
      isConfigured: (provider) => key(provider) !== null,
      call: (entry, request) =>
        Effect.tryPromise({
          try: async () => {
            const apiKey = key(entry.provider);
            if (!apiKey) throw new Error(`${PROVIDER_KEY_ENV[entry.provider]} is not set`);
            const base = {
              adapter: adapterFor(entry, apiKey) as never,
              messages: request.messages as Array<ModelMessage>,
              systemPrompts: [request.system],
              threadId: `opportunitist-${Date.now()}`,
              middleware: request.onUsage
                ? [
                    {
                      name: "usage",
                      onUsage: (_ctx: unknown, u: { promptTokens: number; completionTokens: number; cost?: number }) =>
                        request.onUsage?.({
                          model: llmKey(entry),
                          promptTokens: u.promptTokens,
                          completionTokens: u.completionTokens,
                          cost: typeof u.cost === "number" ? u.cost : null,
                        }),
                    },
                  ]
                : undefined,
            };
            if (request.outputSchema) return await chat({ ...base, outputSchema: request.outputSchema });
            const result = await chat({ ...base, stream: false });
            return result.text;
          },
          catch: (cause) =>
            new ProviderCallError({
              key: llmKey(entry),
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        }),
    });
  });
}

export class Llm extends Context.Service<
  Llm,
  {
    text(task: LlmTask, request: Omit<LlmRequest, "outputSchema">): Effect.Effect<string, ChainExhausted | StoreError>;
    structured<S extends Schema.Top & Schema.ConstraintDecoder<unknown>>(
      task: LlmTask,
      schema: S,
      request: Omit<LlmRequest, "outputSchema">,
    ): Effect.Effect<S["Type"], ChainExhausted | StoreError>;
  }
>()("opportunitist/services/Llm") {
  static readonly layer = Layer.effect(
    Llm,
    Effect.gen(function* () {
      const store = yield* Store;
      const client = yield* LlmClient;
      const redactor = yield* Redactor;

      /** The model boundary: no request leaves without its text redacted. */
      const sanitize = Effect.fn("Llm.sanitize")(function* (request: LlmRequest) {
        const system = yield* redactor.redact(request.system);
        const messages = yield* Effect.forEach(request.messages, (m) =>
          typeof m.content === "string"
            ? Effect.map(redactor.redact(m.content), (content): LlmMessage => ({ ...m, content }))
            : Effect.map(
                Effect.forEach(m.content, (part) =>
                  part.type === "text"
                    ? Effect.map(redactor.redact(part.content), (content): ContentPart => ({ ...part, content }))
                    : Effect.succeed(part),
                ),
                (content): LlmMessage => ({ ...m, content }),
              ),
        );
        return { ...request, system, messages };
      });

      const steps = Effect.fn("Llm.steps")(function* (task: LlmTask, raw: LlmRequest) {
        const sink = yield* Effect.serviceOption(UsageSink);
        const request = { ...(yield* sanitize(raw)), onUsage: Option.isSome(sink) ? sink.value.record : undefined };
        const chain = yield* store.chain(task);
        return chain.map((entry) => ({
          key: llmKey(entry),
          available: client.isConfigured(entry.provider),
          run: client.call(entry, request),
        }));
      });

      return Llm.of({
        text: (task, request) =>
          Effect.gen(function* () {
            const chainSteps = yield* steps(task, request);
            const value = yield* runChain(
              `${task} model`,
              chainSteps.map((s) => ({
                ...s,
                reject: (v: unknown) => (typeof v === "string" && v.trim() ? null : "empty reply"),
              })),
            );
            return String(value);
          }).pipe(Effect.provideService(Store, store)),
        structured: (task, schema, request) =>
          Effect.gen(function* () {
            const decode = Schema.decodeUnknownOption(schema as never);
            const chainSteps = yield* steps(task, { ...request, outputSchema: forLlm(schema) });
            const value = yield* runChain(
              `${task} model`,
              chainSteps.map((s) => ({
                ...s,
                // TanStack AI validates with the schema already; decoding again
                // gives us the typed value and guards adapters in JSON mode.
                reject: (v: unknown) => (decode(v)._tag === "Some" ? null : "reply did not match schema"),
              })),
            );
            return Schema.decodeUnknownSync(schema as never)(value) as never;
          }).pipe(Effect.provideService(Store, store)),
      });
    }),
  );

  /**
   * Scripted replies for tests: each call pops the next reply for its task.
   * An empty queue behaves like every provider failing.
   */
  static scripted(replies: Partial<Record<LlmTask, Array<unknown>>>) {
    const calls: Array<{ task: LlmTask; request: Omit<LlmRequest, "outputSchema"> }> = [];
    const next = (task: LlmTask, request: Omit<LlmRequest, "outputSchema">) =>
      Effect.suspend(() => {
        calls.push({ task, request });
        const queue = replies[task];
        if (!queue || queue.length === 0) {
          return Effect.fail(
            new ChainExhausted({ label: `${task} model`, attempts: [{ key: "script", outcome: "no reply left" }] }),
          );
        }
        return Effect.succeed(queue.shift());
      });
    const layer = Layer.succeed(
      Llm,
      Llm.of({
        text: (task, request) => next(task, request).pipe(Effect.map(String)),
        structured: (task, schema, request) =>
          next(task, request).pipe(Effect.map((reply) => Schema.decodeUnknownSync(schema as never)(reply) as never)),
      }),
    );
    return { layer, calls };
  }
}

export function imagePart(base64: string, mimeType: string): ContentPart {
  return { type: "image", source: { type: "data", value: base64, mimeType } } as ContentPart;
}
