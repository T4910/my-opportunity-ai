import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Item, ItemList, Loading, Section } from "#/components/ui-bits";
import { SettingsNav } from "#/components/SettingsNav";
import { cn } from "#/lib/utils";

type Overview = FunctionReturnType<typeof api.providers.overview>;
type Task = Overview["tasks"][number];
type Provider = Overview["providers"][number]["provider"];
type Status = Pick<
  Task["entries"][number],
  "key" | "calls" | "failures" | "lastError" | "cooldownUntil" | "cooldownReason"
>;

const TASK_HELP: Record<Task["task"], string> = {
  vision: "reads screenshots",
  extract: "finds opportunities in posts; scores your chances",
  research: "writes the research report from fetched pages",
  draft: "emails, form answers, rewrites",
  chat: "the general chat",
};

/** Rounded to the minute so the query isn't re-run on every render. */
function useMinute() {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 60_000) * 60_000), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function minutesLeft(until: number, now: number) {
  const minutes = Math.max(1, Math.round((until - now) / 60_000));
  return minutes >= 120 ? `${Math.round(minutes / 60)} h` : `${minutes} min`;
}

function StatusLine({ status, now }: { status: Status; now: number }) {
  const clear = useOwnerMutation(api.providers.clearCooldown);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="meta flex flex-wrap items-center gap-2">
      <span>
        {status.calls} call{status.calls === 1 ? "" : "s"}
        {status.failures ? `, ${status.failures} failed` : ""}
      </span>
      {status.cooldownUntil !== null && (
        <span className="text-warn" title={status.cooldownReason ?? ""}>
          cooling {minutesLeft(status.cooldownUntil, now)}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => void clear({ key: status.key }).catch((e) => setError(errorMessage(e)))}
          >
            clear
          </button>
        </span>
      )}
      {error && <span className="text-bad">{error}</span>}
      {status.lastError && status.failures > 0 && (
        <span className="max-w-xs truncate" title={status.lastError}>
          last error: {status.lastError}
        </span>
      )}
    </span>
  );
}

function ChainEditor({ task, providers, now }: { task: Task; providers: Overview["providers"]; now: number }) {
  const save = useOwnerMutation(api.providers.saveChain);
  const reset = useOwnerMutation(api.providers.resetChain);
  const [editing, setEditing] = useState(false);
  const saved = () => task.entries.map(({ provider, model }) => ({ provider, model }));
  const [entries, setEntries] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  /** Every edit starts from the saved chain; cancel and reset discard the draft. */
  const startEditing = () => {
    setEntries(saved());
    setError(null);
    setEditing(true);
  };
  const stopEditing = () => {
    setEditing(false);
    setError(null);
  };
  const configured = new Set(providers.filter((p) => p.configured).map((p) => p.provider));

  const move = (i: number, by: number) => {
    const next = [...entries];
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item!);
    setEntries(next);
  };

  return (
    <Section
      title={`${task.task}${task.custom ? "" : " (default)"}`}
      aside={
        !editing && (
          <button type="button" className="meta hover:text-foreground" onClick={startEditing}>
            edit
          </button>
        )
      }
    >
      <p className="meta mb-3">{TASK_HELP[task.task]}</p>
      {!editing ? (
        <ItemList ordered>
          {task.entries.map((e, i) => (
            <Item
              key={e.key}
              muted={!configured.has(e.provider)}
              label={i === 0 ? "first" : `fallback ${i}`}
              title={
                <span className={cn("font-mono", !configured.has(e.provider) && "line-through")}>
                  {e.provider}/{e.model}
                </span>
              }
              meta={<StatusLine status={e} now={now} />}
            />
          ))}
        </ItemList>
      ) : (
        <div className="space-y-2">
          {entries.map((e, i) => (
            <div key={i} className="grid grid-cols-1 items-center gap-2 border-b pb-2 sm:grid-cols-[7rem_minmax(0,1fr)_auto] sm:border-0 sm:pb-0">
              <select
                className="h-9 rounded-sm border bg-background px-2 text-sm"
                value={e.provider}
                onChange={(ev) =>
                  setEntries(entries.map((x, j) => (j === i ? { ...x, provider: ev.target.value as Provider } : x)))
                }
              >
                {providers.map((p) => (
                  <option key={p.provider} value={p.provider}>
                    {p.provider}
                  </option>
                ))}
              </select>
              <Input
                className="font-mono"
                value={e.model}
                onChange={(ev) => setEntries(entries.map((x, j) => (j === i ? { ...x, model: ev.target.value } : x)))}
              />
              <span className="meta flex justify-end gap-1 [&>button]:px-1.5">
                <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button type="button" aria-label="Move down" disabled={i === entries.length - 1} onClick={() => move(i, 1)}>
                  ↓
                </button>
                <button
                  type="button"
                  aria-label="Remove"
                  className="hover:text-bad"
                  onClick={() => setEntries(entries.filter((_, j) => j !== i))}
                >
                  ✕
                </button>
              </span>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEntries([...entries, { provider: "gemini", model: "" }])}
            >
              Add model
            </Button>
            <Button
              size="sm"
              onClick={() =>
                void save({ task: task.task, entries })
                  .then(stopEditing)
                  .catch((err) => setError(errorMessage(err)))
              }
            >
              Save
            </Button>
            {task.custom && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void reset({ task: task.task })
                    .then(stopEditing)
                    .catch((err) => setError(errorMessage(err)))
                }
              >
                Reset to default
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={stopEditing}>
              Cancel
            </Button>
            {error && <span className="meta text-bad">{error}</span>}
          </div>
        </div>
      )}
    </Section>
  );
}

function ProvidersPage() {
  const now = useMinute();
  const overview = useOwnerQuery(api.providers.overview, { now });
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Settings</h1>
      <SettingsNav />
      {overview === undefined ? (
        <Loading />
      ) : (
        <>
          <Section title="API keys">
            <p className="meta mb-2">
              Set in the Convex dashboard (Settings → Environment variables). Models from a provider without a key are
              skipped.
            </p>
            <ul className="grid gap-x-12 gap-y-1.5 text-sm sm:grid-cols-2">
              {overview.providers.map((p) => (
                <li key={p.provider} className="flex justify-between gap-3">
                  <span className="font-mono">{p.env}</span>
                  <span className={cn("meta", p.configured ? "text-good" : "")}>
                    {p.configured ? "set" : "not set"}
                  </span>
                </li>
              ))}
            </ul>
          </Section>
          <p className="meta">
            Each task tries its models in order; a rate limit or quota error moves to the next and cools the failed one
            down. Usage is for {overview.month}.
          </p>
          {overview.tasks.map((t) => (
            <ChainEditor key={t.task} task={t} providers={overview.providers} now={now} />
          ))}
          <Section title="Search and scraping">
            <ItemList>
              {overview.services.map((s) => (
                <Item
                  key={s.key}
                  muted={!s.configured}
                  label={s.configured ? "key set" : "no key"}
                  title={<span className={cn(!s.configured && "line-through")}>{s.label}</span>}
                  meta={<StatusLine status={s} now={now} />}
                />
              ))}
            </ItemList>
          </Section>
        </>
      )}
    </div>
  );
}

export const Route = createFileRoute("/settings/providers")({
  component: ProvidersPage,
});
