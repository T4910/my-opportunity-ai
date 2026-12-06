/**
 * Persistence the provider chains need: chain config, cooldowns, usage
 * counters and the page cache. The live layer talks to Convex through the
 * action context; tests use `Store.memory`.
 */
import { Context, Effect, Layer, Option } from "effect";
import type { ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { DEFAULT_CHAINS, type ChainEntry, type LlmTask } from "../model/providers";
import { StoreError } from "./errors";

export type CachedPage = { url: string; title: string; text: string; via: string; fetchedAt: number };

export class Store extends Context.Service<
  Store,
  {
    chain(task: LlmTask): Effect.Effect<ReadonlyArray<ChainEntry>, StoreError>;
    activeCooldowns(keys: ReadonlyArray<string>, now: number): Effect.Effect<ReadonlySet<string>, StoreError>;
    setCooldown(key: string, until: number, reason: string): Effect.Effect<void, StoreError>;
    recordUsage(
      key: string,
      ok: boolean,
      error: string | null,
      detail?: { label: string; kind: string; status: number | null },
    ): Effect.Effect<void, StoreError>;
    cachedPage(url: string, maxAgeMs: number, now: number): Effect.Effect<Option.Option<CachedPage>, StoreError>;
    cachePage(page: CachedPage): Effect.Effect<void, StoreError>;
  }
>()("opportunitist/services/Store") {
  // Return types are spelled out: inferring them through `internal` would be
  // circular, because the generated API types include this module's users.
  static fromActionCtx(ctx: Pick<ActionCtx, "runQuery" | "runMutation">): Layer.Layer<Store> {
    const call = <A>(label: string, f: () => Promise<A>): Effect.Effect<A, StoreError> =>
      Effect.tryPromise({ try: f, catch: (cause) => new StoreError({ message: `${label} failed`, cause }) });
    return Layer.succeed(
      Store,
      Store.of({
        chain: (task) =>
          call<ReadonlyArray<ChainEntry>>("chain", () => ctx.runQuery(internal.providers.chainForTask, { task })),
        activeCooldowns: (keys, now) =>
          call<Array<string>>("activeCooldowns", () =>
            ctx.runQuery(internal.providers.activeCooldowns, { keys: [...keys], now }),
          ).pipe(Effect.map((active) => new Set(active))),
        setCooldown: (key, until, reason) =>
          call<null>("setCooldown", () => ctx.runMutation(internal.providers.setCooldown, { key, until, reason })),
        recordUsage: (key, ok, error, detail) =>
          call<null>("recordUsage", () => ctx.runMutation(internal.providers.recordUsage, { key, ok, error, detail })),
        cachedPage: (url, maxAgeMs, now) =>
          call<CachedPage | null>("cachedPage", () =>
            ctx.runQuery(internal.pageCache.get, { url, minFetchedAt: now - maxAgeMs }),
          ).pipe(Effect.map(Option.fromNullishOr)),
        cachePage: (page) => call<null>("cachePage", () => ctx.runMutation(internal.pageCache.put, page)),
      }),
    );
  }

  /** In-memory implementation for tests. */
  static memory(initial: { chains?: Partial<Record<LlmTask, ReadonlyArray<ChainEntry>>> } = {}) {
    const cooldowns = new Map<string, number>();
    const usage: Array<{ key: string; ok: boolean; error: string | null }> = [];
    const pages = new Map<string, CachedPage>();
    const layer = Layer.succeed(
      Store,
      Store.of({
        chain: (task) => Effect.succeed(initial.chains?.[task] ?? DEFAULT_CHAINS[task]),
        activeCooldowns: (keys, now) => Effect.succeed(new Set(keys.filter((k) => (cooldowns.get(k) ?? 0) > now))),
        setCooldown: (key, until) => Effect.sync(() => void cooldowns.set(key, until)),
        recordUsage: (key, ok, error) => Effect.sync(() => void usage.push({ key, ok, error })),
        cachedPage: (url, maxAgeMs, now) =>
          Effect.succeed(Option.filter(Option.fromNullishOr(pages.get(url)), (p) => p.fetchedAt >= now - maxAgeMs)),
        cachePage: (page) => Effect.sync(() => void pages.set(page.url, page)),
      }),
    );
    return { layer, cooldowns, usage, pages };
  }
}
