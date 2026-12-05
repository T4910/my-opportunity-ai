/**
 * The "Application" section of an opportunity: start a preparation, watch it
 * run, then review the email draft, the pre-filled form or the apply sheet.
 */
import { useState } from "react";
import type { Doc } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { Section } from "#/components/ui-bits";

type Opportunity = Doc<"opportunities">;

export function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="meta shrink-0 hover:text-foreground"
      onClick={() =>
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        })
      }
    >
      {copied ? "copied" : "copy"}
    </button>
  );
}

function Flags({ flags }: { flags: ReadonlyArray<string> }) {
  if (flags.length === 0) return null;
  return (
    <div className="mb-4 rounded-sm border border-dashed p-3">
      <p className="label-caps mb-1">check before sending</p>
      <ul className="list-disc space-y-0.5 pl-5 text-sm">
        {flags.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
    </div>
  );
}

function EmailDraft({
  draft,
  gmailDraftId,
}: {
  draft: NonNullable<Opportunity["draft"]>;
  gmailDraftId: string | null;
}) {
  const full = `Subject: ${draft.subject}\n\n${draft.body}`;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="meta">
          to {draft.to || "(no address found)"} · {draft.attachmentIds.length} attachment
          {draft.attachmentIds.length === 1 ? "" : "s"} ·{" "}
          {gmailDraftId ? (
            <a href="https://mail.google.com/mail/#drafts" target="_blank" rel="noreferrer">
              in Gmail drafts (not sent)
            </a>
          ) : (
            <span className="text-warn">not in Gmail</span>
          )}
        </p>
        <CopyButton value={full} />
      </div>
      <p className="text-sm font-semibold">{draft.subject}</p>
      <p className="whitespace-pre-wrap rounded-sm border bg-card p-3 text-sm">{draft.body}</p>
    </div>
  );
}

function ApplySheet({ sheet }: { sheet: Opportunity["applySheet"] }) {
  return (
    <dl className="divide-y">
      {sheet.map((f, i) => (
        <div key={`${i}:${f.field}`} className="flex items-start justify-between gap-4 py-2">
          <div className="min-w-0">
            <dt className="label-caps">{f.field}</dt>
            <dd className="whitespace-pre-wrap text-sm">
              {f.answer || <span className="meta">(fill in yourself)</span>}
            </dd>
          </div>
          {f.answer && <CopyButton value={f.answer} />}
        </div>
      ))}
    </dl>
  );
}

export function ApplicationPanel({ opportunity: o }: { opportunity: Opportunity }) {
  const prepare = useOwnerMutation(api.applications.prepare);
  const run = useOwnerQuery(api.applications.latestRun, { id: o._id });
  const [error, setError] = useState<string | null>(null);
  const busy = run?.status === "queued" || run?.status === "running";
  const prepared = o.preparedAt !== undefined;

  const action = (
    <Button
      size="sm"
      variant={prepared ? "outline" : "default"}
      disabled={busy}
      onClick={() => {
        setError(null);
        void prepare({ id: o._id }).catch((e) => setError(errorMessage(e)));
      }}
    >
      {busy ? "preparing…" : prepared ? "Prepare again" : "Prepare application"}
    </Button>
  );

  return (
    <Section title="Application" aside={action}>
      {error && <p className="meta mb-2 text-bad">{error}</p>}
      {run?.status === "failed" && !busy && <p className="meta mb-2 text-bad">Last attempt failed: {run.error}</p>}
      {!prepared && !busy && (
        <p className="text-sm text-muted-foreground">
          Drafts the email in Gmail (never sent), pre-fills a Google Form, or writes a copy-ready sheet for a portal.
        </p>
      )}
      {prepared && <Flags flags={o.applyFlags ?? []} />}
      {o.draft && <EmailDraft draft={o.draft} gmailDraftId={o.gmailDraftId} />}
      {o.prefilledFormUrl && (
        <p className="mb-3 text-sm">
          <a href={o.prefilledFormUrl} target="_blank" rel="noreferrer">
            Open the pre-filled form →
          </a>{" "}
          <span className="meta">review every answer before submitting</span>
        </p>
      )}
      {o.applySheet.length > 0 && <ApplySheet sheet={o.applySheet} />}
    </Section>
  );
}
