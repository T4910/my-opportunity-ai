/**
 * Web search and page fetching, each a chain of free tiers.
 *
 * Search:  Tavily → Gemini 2.5 Flash-Lite with Google Search grounding → Firecrawl
 * Scraper: page cache (7 days) → plain fetch → Jina Reader → Firecrawl
 *
 * All calls are plain `fetch` against documented REST endpoints, so they work
 * in Convex's default runtime and need no SDKs.
 */
import { Clock, Context, Effect, Layer, Option } from "effect";
import { optionalEnv } from "../lib/env";
import { canonicalUrl, htmlToText, truncate } from "../model/text";
import { runChain, type ChainStep } from "./chain";
import { ChainExhausted, ProviderCallError, type StoreError } from "./errors";
import { Store } from "./Store";

export type SearchResult = { title: string; url: string; snippet: string };
export type Page = { url: string; title: string; text: string; via: string };

export const PAGE_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
export const MIN_PAGE_CHARS = 500;
const MAX_PAGE_CHARS = 40_000;
const TIMEOUT_MS = 20_000;

export class Web extends Context.Service<
  Web,
  {
    search(query: string, limit?: number): Effect.Effect<ReadonlyArray<SearchResult>, ChainExhausted | StoreError>;
    /** `maxAgeMs` overrides the 7-day cache, e.g. for listing pages that change daily. */
    fetchPage(url: string, options?: { maxAgeMs?: number }): Effect.Effect<Page, ChainExhausted | StoreError>;
    /** Raw HTML with redirects followed, uncached (for Google Forms). */
    fetchHtml(url: string): Effect.Effect<{ url: string; html: string }, ProviderCallError>;
  }
>()("opportunitist/services/Web") {
  static readonly layer = Layer.effect(
    Web,
    Effect.gen(function* () {
      const store = yield* Store;
      const env = (name: string) => optionalEnv(name);

      const http = (key: string, url: string, init: RequestInit = {}) =>
        Effect.tryPromise({
          try: async () => {
            const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
            if (!response.ok) {
              const body = await response.text().catch(() => "");
              const retryAfter = response.headers.get("retry-after");
              throw Object.assign(
                new Error(
                  `HTTP ${response.status}${retryAfter ? ` retry-after ${retryAfter}s` : ""}: ${truncate(body, 300)}`,
                ),
                { status: response.status },
              );
            }
            return response;
          },
          catch: (cause) =>
            new ProviderCallError({ key, message: cause instanceof Error ? cause.message : String(cause), cause }),
        });

      const json = (key: string, url: string, init: RequestInit) =>
        http(key, url, init).pipe(
          Effect.flatMap((r) =>
            Effect.tryPromise({
              try: () => r.json() as Promise<unknown>,
              catch: (cause) => new ProviderCallError({ key, message: "invalid JSON", cause }),
            }),
          ),
        );

      const text = (key: string, url: string, init: RequestInit = {}) =>
        http(key, url, init).pipe(
          Effect.flatMap((r) =>
            Effect.tryPromise({
              try: () => r.text(),
              catch: (cause) => new ProviderCallError({ key, message: "unreadable body", cause }),
            }),
          ),
        );

      // ---- search providers ---------------------------------------------
      const tavily = (query: string, limit: number): ChainStep<ReadonlyArray<SearchResult>> => ({
        key: "search:tavily",
        available: env("TAVILY_API_KEY") !== null,
        run: json("search:tavily", "https://api.tavily.com/search", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${env("TAVILY_API_KEY")}` },
          body: JSON.stringify({ query, max_results: limit, search_depth: "basic" }),
        }).pipe(
          Effect.map((body) =>
            ((body as { results?: Array<{ title?: string; url?: string; content?: string }> }).results ?? [])
              .filter((r) => r.url)
              .map((r) => ({ title: r.title ?? "", url: r.url!, snippet: truncate(r.content ?? "", 400) })),
          ),
        ),
        reject: (results) => (results.length ? null : "no results"),
      });

      const geminiGrounded = (query: string, limit: number): ChainStep<ReadonlyArray<SearchResult>> => ({
        key: "search:gemini-grounding",
        available: env("GEMINI_API_KEY") !== null,
        run: json(
          "search:gemini-grounding",
          "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent",
          {
            method: "POST",
            headers: { "content-type": "application/json", "x-goog-api-key": env("GEMINI_API_KEY") ?? "" },
            body: JSON.stringify({
              contents: [
                {
                  role: "user",
                  parts: [{ text: `Search the web for: ${query}\nList the most relevant official pages.` }],
                },
              ],
              tools: [{ google_search: {} }],
            }),
          },
        ).pipe(
          Effect.map((body) => {
            type Chunk = { web?: { uri?: string; title?: string } };
            const candidates = (
              body as { candidates?: Array<{ groundingMetadata?: { groundingChunks?: Array<Chunk> } }> }
            ).candidates;
            const chunks = candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
            return chunks
              .filter((c) => c.web?.uri)
              .slice(0, limit)
              .map((c) => ({ title: c.web?.title ?? "", url: c.web!.uri!, snippet: "" }));
          }),
        ),
        reject: (results) => (results.length ? null : "no results"),
      });

      const firecrawlSearch = (query: string, limit: number): ChainStep<ReadonlyArray<SearchResult>> => ({
        key: "search:firecrawl",
        available: env("FIRECRAWL_API_KEY") !== null,
        run: json("search:firecrawl", "https://api.firecrawl.dev/v2/search", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${env("FIRECRAWL_API_KEY")}` },
          body: JSON.stringify({ query, limit }),
        }).pipe(
          Effect.map((body) => {
            type Hit = { title?: string; url?: string; description?: string };
            const data = (body as { data?: { web?: Array<Hit> } | Array<Hit> }).data;
            const hits = Array.isArray(data) ? data : (data?.web ?? []);
            return hits
              .filter((h) => h.url)
              .map((h) => ({ title: h.title ?? "", url: h.url!, snippet: h.description ?? "" }));
          }),
        ),
        reject: (results) => (results.length ? null : "no results"),
      });

      // ---- scrapers -------------------------------------------------------
      const tooShort = (page: Page) => (page.text.length >= MIN_PAGE_CHARS ? null : `only ${page.text.length} chars`);

      const plainFetch = (url: string): ChainStep<Page> => ({
        key: "scrape:fetch",
        available: true,
        run: text("scrape:fetch", url, {
          headers: {
            "user-agent": "Mozilla/5.0 (compatible; OpportunitistBot/1.0; personal research assistant)",
            accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
          },
        }).pipe(Effect.map((html) => ({ url, via: "fetch", ...htmlToText(html) }))),
        reject: tooShort,
      });

      const jina = (url: string): ChainStep<Page> => {
        const apiKey = env("JINA_API_KEY");
        return {
          key: "scrape:jina",
          available: true, // keyless use is allowed at 20 RPM
          run: text("scrape:jina", `https://r.jina.ai/${url}`, {
            headers: {
              "x-return-format": "markdown",
              ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
            },
          }).pipe(
            Effect.map((body) => {
              const title = /^Title:\s*(.+)$/m.exec(body)?.[1]?.trim() ?? "";
              const content = body.split(/^Markdown Content:\s*$/m)[1] ?? body;
              return { url, title, text: content.trim(), via: "jina" };
            }),
          ),
          reject: tooShort,
        };
      };

      const firecrawlScrape = (url: string): ChainStep<Page> => ({
        key: "scrape:firecrawl",
        available: env("FIRECRAWL_API_KEY") !== null,
        run: json("scrape:firecrawl", "https://api.firecrawl.dev/v2/scrape", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${env("FIRECRAWL_API_KEY")}` },
          body: JSON.stringify({ url, formats: ["markdown"], onlyMainContent: true }),
        }).pipe(
          Effect.map((body) => {
            const data = (body as { data?: { markdown?: string; metadata?: { title?: string } } }).data;
            return { url, title: data?.metadata?.title ?? "", text: data?.markdown ?? "", via: "firecrawl" };
          }),
        ),
        reject: tooShort,
      });

      const search = Effect.fn("Web.search")(function* (query: string, limit = 5) {
        return yield* runChain("search", [
          tavily(query, limit),
          geminiGrounded(query, limit),
          firecrawlSearch(query, limit),
        ]);
      });

      const fetchPage = Effect.fn("Web.fetchPage")(function* (url: string, maxAgeMs: number = PAGE_CACHE_MS) {
        const key = canonicalUrl(url) ?? url;
        const now = yield* Clock.currentTimeMillis;
        const cached = yield* store.cachedPage(key, maxAgeMs, now);
        if (Option.isSome(cached)) return { ...cached.value, url } satisfies Page;
        const page = yield* runChain("scraper", [plainFetch(url), jina(url), firecrawlScrape(url)]);
        const trimmed = { ...page, text: truncate(page.text, MAX_PAGE_CHARS) };
        yield* store.cachePage({ ...trimmed, url: key, fetchedAt: yield* Clock.currentTimeMillis });
        return trimmed;
      });

      const fetchHtml = (url: string) =>
        http("fetch:html", url, { headers: { "user-agent": "Mozilla/5.0 (compatible; OpportunitistBot/1.0)" } }).pipe(
          Effect.flatMap((response) =>
            Effect.tryPromise({
              try: async () => ({ url: response.url || url, html: await response.text() }),
              catch: (cause) => new ProviderCallError({ key: "fetch:html", message: "unreadable body", cause }),
            }),
          ),
        );

      return Web.of({
        search: (query, limit) => search(query, limit).pipe(Effect.provideService(Store, store)),
        fetchPage: (url, options) => fetchPage(url, options?.maxAgeMs).pipe(Effect.provideService(Store, store)),
        fetchHtml,
      });
    }),
  );

  /** Fixture-backed implementation for tests. */
  static fixtures(input: {
    search?: Record<string, ReadonlyArray<SearchResult>>;
    pages?: Record<string, Page>;
    html?: Record<string, string>;
  }) {
    const log = {
      searches: [] as Array<string>,
      fetches: [] as Array<string>,
      /** The options each fetch was called with, to check cache-age overrides. */
      fetchOptions: [] as Array<{ url: string; maxAgeMs: number | null }>,
    };
    const layer = Layer.succeed(
      Web,
      Web.of({
        search: (query) =>
          Effect.sync(() => {
            log.searches.push(query);
            return input.search?.[query] ?? Object.values(input.search ?? {})[0] ?? [];
          }),
        fetchPage: (url, options) =>
          Effect.gen(function* () {
            log.fetches.push(url);
            log.fetchOptions.push({ url, maxAgeMs: options?.maxAgeMs ?? null });
            const page = input.pages?.[url];
            if (!page) {
              return yield* new ChainExhausted({
                label: "scraper",
                attempts: [{ key: "fixture", outcome: "no page" }],
              });
            }
            return page;
          }),
        fetchHtml: (url) => {
          const html = input.html?.[url];
          return html === undefined
            ? Effect.fail(new ProviderCallError({ key: "fixture", message: `no html for ${url}`, cause: null }))
            : Effect.succeed({ url, html });
        },
      }),
    );
    return { layer, log };
  }
}
