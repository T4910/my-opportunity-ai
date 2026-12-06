/**
 * Provider chains, error classification and cooldown rules. Pure.
 */

export type LlmTask = "vision" | "draft" | "extract" | "research" | "chat";
export type ProviderName = "gemini" | "groq" | "openrouter" | "openai" | "anthropic";
export type ChainEntry = { provider: ProviderName; model: string };

export const LLM_TASKS: ReadonlyArray<LlmTask> = ["vision", "draft", "extract", "research", "chat"];
export const PROVIDERS: ReadonlyArray<ProviderName> = ["gemini", "groq", "openrouter", "openai", "anthropic"];

export const PROVIDER_KEY_ENV: Record<ProviderName, string> = {
  gemini: "GEMINI_API_KEY",
  groq: "GROQ_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
};

/**
 * Defaults used until the user edits a chain in /settings/providers. Model ids
 * come from the installed TanStack AI adapters' model lists; which of them
 * are free changes over time, which is why the chains are editable.
 *
 * The OpenRouter fallbacks are paid but cost well under a cent per call. They
 * scored best of 16 cheap models on extraction, eligibility and long-page
 * research tests (December 2026); the free OpenRouter models failed most calls.
 * Groq's free tier rejects research-sized prompts (413), so research skips it.
 */
export const DEFAULT_CHAINS: Record<LlmTask, ReadonlyArray<ChainEntry>> = {
  vision: [
    { provider: "gemini", model: "gemini-3.5-flash" },
    { provider: "openrouter", model: "qwen/qwen4-35b-a3b" },
    { provider: "openrouter", model: "z-ai/glm-5.3-flash" },
    { provider: "openrouter", model: "nvidia/nemotron-3.5-super-vl:free" },
  ],
  draft: [
    { provider: "gemini", model: "gemini-3.1-pro-preview" },
    { provider: "gemini", model: "gemini-3.5-flash" },
    { provider: "openrouter", model: "deepseek/deepseek-v4-flash" },
    { provider: "openrouter", model: "minimax/minimax-m3" },
    { provider: "groq", model: "openai/gpt-oss-120b" },
  ],
  extract: [
    { provider: "gemini", model: "gemini-3.5-flash-lite" },
    { provider: "openrouter", model: "deepseek/deepseek-v4-flash" },
    { provider: "groq", model: "openai/gpt-oss-120b" },
    { provider: "openrouter", model: "qwen/qwen4-35b-a3b" },
  ],
  research: [
    { provider: "gemini", model: "gemini-3.5-flash" },
    { provider: "openrouter", model: "deepseek/deepseek-v4-flash" },
    { provider: "openrouter", model: "qwen/qwen4-35b-a3b" },
    { provider: "openrouter", model: "z-ai/glm-5.3-flash" },
  ],
  chat: [
    { provider: "gemini", model: "gemini-3.1-pro-preview" },
    { provider: "gemini", model: "gemini-3.5-flash" },
    { provider: "openrouter", model: "deepseek/deepseek-v4-flash" },
    { provider: "openrouter", model: "minimax/minimax-m3" },
    { provider: "groq", model: "openai/gpt-oss-120b" },
  ],
};

/** Models that no longer work: removed from saved chains by `providers.applyRecommendedFallbacks`. */
export const RETIRED_MODELS: ReadonlyArray<ChainEntry> = [
  { provider: "openrouter", model: "google/gemma-4-31b-it:free" },
  { provider: "gemini", model: "gemini-2.5-flash" },
];

/** A saved chain without retired models, with the default OpenRouter fallbacks appended (up to the limit). */
export function withRecommendedFallbacks(task: LlmTask, saved: ReadonlyArray<ChainEntry>): Array<ChainEntry> {
  const retired = new Set(RETIRED_MODELS.map(llmKey));
  const kept = saved.filter((e) => !retired.has(llmKey(e)));
  const present = new Set(kept.map(llmKey));
  const extra = DEFAULT_CHAINS[task].filter((e) => e.provider === "openrouter" && !present.has(llmKey(e)));
  return [...kept, ...extra].slice(0, MAX_CHAIN_LENGTH);
}

export const llmKey = (entry: ChainEntry) => `llm:${entry.provider}:${entry.model}`;

export type FailureKind = "rateLimit" | "dailyQuota" | "tooLarge" | "auth" | "badRequest" | "transient" | "unknown";

/** Classify a provider error from its status and message. */
export function classifyFailure(error: unknown): {
  kind: FailureKind;
  status: number | null;
  message: string;
  retryAfterMs: number | null;
} {
  const record = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error);
  const rawStatus =
    record.status ?? record.statusCode ?? (record.response as Record<string, unknown> | undefined)?.status;
  const statusFromMessage = /\b(4\d\d|5\d\d)\b/.exec(message)?.[1];
  const status = typeof rawStatus === "number" ? rawStatus : statusFromMessage ? Number(statusFromMessage) : null;
  const retryAfterSeconds = /retry(?:[- ]after|Delay)?["':\s]*(\d+(?:\.\d+)?)\s*s/i.exec(message)?.[1];
  const retryAfterMs = retryAfterSeconds ? Math.ceil(Number(retryAfterSeconds) * 1000) : null;
  const lower = message.toLowerCase();

  let kind: FailureKind = "unknown";
  if (/per.?day|daily|requests per day|rpd|free.?tier.*exhausted|quota exceeded for metric.*per_day/.test(lower))
    kind = "dailyQuota";
  // Groq answers an over-long prompt with 413 and a "tokens per minute" note; waiting won't help.
  else if (
    status === 413 ||
    /request too large|payload too large|context length|maximum context|too many tokens/.test(lower)
  )
    kind = "tooLarge";
  else if (status === 429 || /rate.?limit|resource_exhausted|too many requests|quota/.test(lower)) kind = "rateLimit";
  else if (status === 401 || status === 403 || /api key|unauthori[sz]ed|permission denied|invalid.*key/.test(lower))
    kind = "auth";
  else if (status === 400 || status === 404 || status === 422) kind = "badRequest";
  else if (
    (status !== null && status >= 500) ||
    /timeout|timed out|econnreset|fetch failed|network|overloaded|unavailable/.test(lower)
  )
    kind = "transient";
  return { kind, status, message: message.slice(0, 1_500), retryAfterMs };
}

const MINUTE = 60_000;

/** When a failing entry may be tried again, or null for no cooldown. */
export function cooldownUntil(kind: FailureKind, now: number, retryAfterMs: number | null): number | null {
  switch (kind) {
    case "rateLimit":
      return now + Math.min(Math.max(retryAfterMs ?? MINUTE, 5_000), 15 * MINUTE);
    case "dailyQuota": {
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      return midnight.getTime();
    }
    case "auth":
      return now + 30 * MINUTE;
    case "transient":
      return now + MINUTE;
    default:
      return null;
  }
}

export function monthKey(now: number): string {
  return new Date(now).toISOString().slice(0, 7);
}

/** Non-LLM services in chains, and the env var that enables each (null = always on). */
export const SERVICE_KEYS: ReadonlyArray<{ key: string; label: string; env: string | null }> = [
  { key: "search:tavily", label: "Tavily search", env: "TAVILY_API_KEY" },
  { key: "search:gemini-grounding", label: "Gemini grounded search", env: "GEMINI_API_KEY" },
  { key: "search:firecrawl", label: "Firecrawl search", env: "FIRECRAWL_API_KEY" },
  { key: "scrape:fetch", label: "Plain fetch", env: null },
  { key: "scrape:jina", label: "Jina Reader", env: null },
  { key: "scrape:firecrawl", label: "Firecrawl scrape", env: "FIRECRAWL_API_KEY" },
];

export const MAX_CHAIN_LENGTH = 6;

/** Trims, drops blanks and duplicates. Returns an error message for an unusable chain. */
export function cleanChain(entries: ReadonlyArray<ChainEntry>): { entries: Array<ChainEntry> } | { error: string } {
  const seen = new Set<string>();
  const clean: Array<ChainEntry> = [];
  for (const e of entries) {
    const model = e.model.trim();
    if (!model || /\s/.test(model)) continue;
    const key = llmKey({ provider: e.provider, model });
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push({ provider: e.provider, model });
  }
  if (clean.length === 0) return { error: "A chain needs at least one model" };
  if (clean.length > MAX_CHAIN_LENGTH) return { error: `At most ${MAX_CHAIN_LENGTH} models per chain` };
  return { entries: clean };
}
