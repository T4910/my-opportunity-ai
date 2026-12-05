import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Loading, Section, formatDate } from "#/components/ui-bits";
import { SettingsNav } from "#/components/SettingsNav";

function DiscoveryPage() {
  const sources = useOwnerQuery(api.discovery.list, {});
  const add = useOwnerMutation(api.discovery.add);
  const setActive = useOwnerMutation(api.discovery.setActive);
  const remove = useOwnerMutation(api.discovery.remove);
  const checkNow = useOwnerMutation(api.discovery.checkNow);
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [status, setStatus] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Settings</h1>
      <SettingsNav />
      <Section title="Watched pages">
        <p className="meta mb-3">
          Listing pages (a job board, a scholarship roundup, a lab's openings page). Each morning I read them, pick what
          fits your preferences on /profile, and research up to 6 new ones. Results come to Telegram.
        </p>
        <form
          className="mb-4 grid gap-2 sm:grid-cols-[1fr_12rem_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            void add({ url, label })
              .then(() => {
                setUrl("");
                setLabel("");
                setStatus(null);
              })
              .catch((err) => setStatus(errorMessage(err)));
          }}
        >
          <Input placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
          <Input placeholder="Label (optional)" value={label} onChange={(e) => setLabel(e.target.value)} />
          <Button type="submit" size="sm" disabled={!url.trim()}>
            Watch
          </Button>
        </form>
        {status && <p className="meta mb-2">{status}</p>}
        {sources === undefined ? (
          <Loading />
        ) : sources.length === 0 ? (
          <p className="text-sm text-muted-foreground">Not watching anything yet.</p>
        ) : (
          <ul className="divide-y">
            {sources.map((s) => (
              <li key={s._id} className="flex items-start justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className={s.active ? "" : "text-muted-foreground"}>{s.label}</p>
                  <a href={s.url} target="_blank" rel="noreferrer" className="meta block truncate">
                    {s.url}
                  </a>
                  <p className={`meta ${s.lastError ? "text-bad" : ""}`}>
                    {s.lastCheckedAt ? `checked ${formatDate(s.lastCheckedAt)}` : "not checked yet"} · {s.seen} seen
                    {s.lastError ? ` · ${s.lastError}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 gap-3">
                  <button
                    type="button"
                    className="meta hover:text-foreground"
                    onClick={() =>
                      void checkNow({ id: s._id })
                        .then(() => setStatus(`checking ${s.label}; results go to Telegram`))
                        .catch((err) => setStatus(errorMessage(err)))
                    }
                  >
                    check now
                  </button>
                  <button
                    type="button"
                    className="meta hover:text-foreground"
                    onClick={() => void setActive({ id: s._id, active: !s.active })}
                  >
                    {s.active ? "pause" : "resume"}
                  </button>
                  <button type="button" className="meta hover:text-bad" onClick={() => void remove({ id: s._id })}>
                    delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

export const Route = createFileRoute("/settings/discovery")({
  component: DiscoveryPage,
});
