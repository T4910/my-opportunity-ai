import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import type { Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { Textarea } from "#/components/ui/textarea";
import { Section } from "#/components/ui-bits";

function RunStatus({ runId }: { runId: Id<"runs"> }) {
  const run = useOwnerQuery(api.runs.get, { runId });
  if (!run) return <p className="meta">queued…</p>;
  if (run.status === "queued" || run.status === "running")
    return <p className="meta">{run.status}… research takes 30–120 s</p>;
  if (run.status === "failed") return <p className="meta text-bad">failed: {run.error}</p>;
  if (run.opportunityIds.length === 0) return <p className="meta">No opportunity found in that.</p>;
  return (
    <div className="space-y-1">
      {run.error && <p className="meta text-warn">some items failed: {run.error}</p>}
      <p className="meta">
        done — {run.opportunityIds.length} opportunit{run.opportunityIds.length === 1 ? "y" : "ies"}:
      </p>
      <ul className="space-y-1">
        {run.opportunityIds.map((id) => (
          <li key={id}>
            <Link to="/opportunities/$id" params={{ id }} className="text-sm">
              open {id.slice(-6)} →
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Inbox() {
  const submit = useOwnerMutation(api.runs.submitIntake);
  const generateUploadUrl = useOwnerMutation(api.vault.generateUploadUrl);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState<Array<Id<"runs">>>([]);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      let imageStorageId: Id<"_storage"> | null = null;
      if (file) {
        const url = await generateUploadUrl({});
        const response = await fetch(url, { method: "POST", headers: { "content-type": file.type }, body: file });
        if (!response.ok) throw new Error("Upload failed");
        imageStorageId = ((await response.json()) as { storageId: Id<"_storage"> }).storageId;
      }
      const runId = await submit({ text, imageStorageId });
      setRuns((previous) => [runId, ...previous]);
      setText("");
      setFile(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <Section title="New opportunity">
        <form onSubmit={onSubmit} className="space-y-3">
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Paste a job post, a scholarship announcement or a link…"
            rows={7}
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="meta cursor-pointer">
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              {file ? `screenshot: ${file.name}` : "+ attach screenshot"}
            </label>
            <Button type="submit" disabled={busy || (!text.trim() && !file)}>
              {busy ? "Sending…" : "Research it"}
            </Button>
          </div>
          {error && <p className="meta text-bad">{error}</p>}
        </form>
      </Section>
      {runs.length > 0 && (
        <Section title="This session">
          <ul className="space-y-3">
            {runs.map((id) => (
              <li key={id}>
                <RunStatus runId={id} />
              </li>
            ))}
          </ul>
        </Section>
      )}
      <p className="meta">Tip: forwarding the post to the Telegram bot does the same thing.</p>
    </div>
  );
}

export const Route = createFileRoute("/")({
  component: Inbox,
});
