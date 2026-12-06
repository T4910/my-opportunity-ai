import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { Item, ItemList, Loading, Section } from "#/components/ui-bits";
import { SettingsNav } from "#/components/SettingsNav";
import { cn } from "#/lib/utils";

type Failure = FunctionReturnType<typeof api.failures.list>["open"][number];
type LogEntry = FunctionReturnType<typeof api.failures.recentLog>[number];

const TASK_LABELS: Record<Failure["task"], string> = {
  research: "research",
  intake: "message",
  prepare: "application",
  readSource: "linked page",
  review: "review",
};

function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** Lagos time, which is what the rest of the app shows. */
function formatTime(ms: number) {
  return new Date(ms).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Lagos",
  });
}

function relative(at: number, now: number) {
  const minutes = Math.round((at - now) / 60_000);
  if (minutes <= 0) return "due now";
  if (minutes < 90) return `in ${minutes} min`;
  return `in ${Math.round(minutes / 60)} h`;
}

function whenLine(f: Failure, now: number) {
  if (f.status === "retrying") return "retrying now…";
  if (f.status === "gaveUp") return `gave up after ${f.tries} tries · retry by hand`;
  if (f.status === "waiting" && f.nextRetryAt !== null)
    return `try ${f.tries + 1} ${relative(f.nextRetryAt, now)} (${formatTime(f.nextRetryAt)})`;
  if (f.status === "resolved" && f.resolvedAt)
    return `worked ${formatTime(f.resolvedAt)} after ${f.tries} failed tries`;
  return `dismissed · last failed ${formatTime(f.lastTriedAt)}`;
}

function FailureItem({ failure: f, now }: { failure: Failure; now: number }) {
  const retry = useOwnerMutation(api.failures.retryNow);
  const dismiss = useOwnerMutation(api.failures.dismiss);
  const [error, setError] = useState<string | null>(null);
  const open = f.status === "waiting" || f.status === "gaveUp";
  const run = (p: Promise<unknown>) => void p.catch((e) => setError(errorMessage(e)));
  return (
    <Item
      label={TASK_LABELS[f.task]}
      muted={!open && f.status !== "retrying"}
      title={
        f.opportunityId ? (
          <Link to="/opportunities/$id" params={{ id: f.opportunityId }}>
            {f.label}
          </Link>
        ) : (
          f.label
        )
      }
      meta={<span className={cn(f.status === "gaveUp" && "text-bad")}>{whenLine(f, now)}</span>}
      actions={
        open && (
          <>
            <button type="button" className="hover:text-foreground" onClick={() => run(retry({ id: f._id }))}>
              retry now
            </button>
            <button type="button" className="hover:text-bad" onClick={() => run(dismiss({ id: f._id }))}>
              dismiss
            </button>
          </>
        )
      }
    >
      <details>
        <summary className="meta cursor-pointer">{f.error.split("\n")[0]!.slice(0, 160)}</summary>
        <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs">{f.error}</pre>
        {f.attempts.length > 0 && (
          <ul className="meta mt-2 space-y-0.5">
            {f.attempts.map((a) => (
              <li key={a.key}>
                <code>{a.key}</code> — {a.outcome}
              </li>
            ))}
          </ul>
        )}
      </details>
      {error && <p className="meta text-bad">{error}</p>}
    </Item>
  );
}

function LogList({ entries }: { entries: ReadonlyArray<LogEntry> }) {
  const [filter, setFilter] = useState<"all" | "tasks" | "providers">("all");
  const shown = entries.filter((e) =>
    filter === "all" ? true : filter === "tasks" ? e.scope.startsWith("task:") : !e.scope.startsWith("task:"),
  );
  return (
    <>
      <div className="mb-2 flex gap-3">
        {(["all", "tasks", "providers"] as const).map((f) => (
          <button
            key={f}
            type="button"
            className={cn("meta", filter === f && "text-foreground underline")}
            onClick={() => setFilter(f)}
          >
            {f}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="meta">No errors in the last 14 days.</p>
      ) : (
        <ul className="divide-y text-sm">
          {shown.map((e) => (
            <li key={e._id} className="py-1.5">
              <details>
                <summary className="cursor-pointer">
                  <span className="meta">{formatTime(e._creationTime)}</span> <code className="text-xs">{e.scope}</code>{" "}
                  <span className="meta">
                    {e.kind}
                    {e.status ? ` ${e.status}` : ""}
                    {e.label ? ` · ${e.label}` : ""}
                  </span>
                  <span className="block truncate text-muted-foreground">{e.message}</span>
                </summary>
                <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs">
                  {e.message}
                </pre>
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function FailuresPage() {
  const now = useNow();
  const failures = useOwnerQuery(api.failures.list, {});
  const log = useOwnerQuery(api.failures.recentLog, { limit: 200 });
  const retry = useOwnerMutation(api.failures.retryNow);
  const [status, setStatus] = useState<string | null>(null);
  const retryable = failures?.open.filter((f) => f.status !== "retrying").length ?? 0;

  async function copyReport() {
    const report = {
      generatedAt: new Date().toISOString(),
      failures: failures ?? null,
      errorLog: log ?? null,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setStatus("Copied. Paste it into a message to get help debugging.");
    } catch (e) {
      setStatus(errorMessage(e));
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Settings</h1>
      <SettingsNav />
      <p className="meta">
        Failed work is retried automatically after 10 min, 30 min, 2 h, 6 h and 24 h. When every model was rate-limited
        or out of quota, the retry waits until one is available again. In Telegram, /retry and /errors show the same.
      </p>
      {failures === undefined ? (
        <Loading />
      ) : (
        <>
          <Section
            title={`Waiting to retry (${failures.open.length})`}
            aside={
              <div className="flex items-center gap-2">
                {retryable > 1 && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void retry({})
                        .then((n) => setStatus(`Retrying ${n} item${n === 1 ? "" : "s"}…`))
                        .catch((e) => setStatus(errorMessage(e)))
                    }
                  >
                    Retry all
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => void copyReport()}>
                  Copy debug report
                </Button>
              </div>
            }
          >
            {status && <p className="meta mb-2">{status}</p>}
            {failures.open.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nothing is waiting. Everything that failed has worked since.
              </p>
            ) : (
              <ItemList>
                {failures.open.map((f) => (
                  <FailureItem key={f._id} failure={f} now={now} />
                ))}
              </ItemList>
            )}
          </Section>
          {failures.closed.length > 0 && (
            <Section title="Recently closed">
              <ItemList>
                {failures.closed.map((f) => (
                  <FailureItem key={f._id} failure={f} now={now} />
                ))}
              </ItemList>
            </Section>
          )}
        </>
      )}
      <Section title="Error log (14 days)">{log === undefined ? <Loading /> : <LogList entries={log} />}</Section>
    </div>
  );
}

export const Route = createFileRoute("/settings/failures")({
  component: FailuresPage,
});
