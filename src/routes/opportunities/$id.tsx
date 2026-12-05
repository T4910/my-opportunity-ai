import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { api } from "../../../convex/_generated/api";
import { applyTarget } from "#/lib/apply";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { Deadline, Empty, Loading, Score, Section, StatusTag } from "#/components/ui-bits";

type Opportunity = Doc<"opportunities">;
const STATUSES: ReadonlyArray<Opportunity["status"]> = [
  "assessed",
  "preparing",
  "applied",
  "interviewing",
  "outcome",
  "skipped",
];

function CopyButton({ value }: { value: string }) {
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

function StatusControl({ opportunity }: { opportunity: Opportunity }) {
  const setStatus = useOwnerMutation(api.opportunities.setStatus);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {STATUSES.map((s) => (
        <button
          key={s}
          type="button"
          disabled={s === opportunity.status}
          className="meta rounded-sm border px-2 py-1 hover:text-foreground disabled:bg-card disabled:text-foreground"
          onClick={() =>
            void setStatus({ id: opportunity._id, status: s, outcome: s === "outcome" ? "accepted" : undefined }).catch(
              (e) => setError(errorMessage(e)),
            )
          }
        >
          {s}
        </button>
      ))}
      {error && <span className="meta text-bad">{error}</span>}
    </div>
  );
}

function OpportunityPage() {
  const { id } = Route.useParams();
  const { go } = Route.useSearch();
  const opportunity = useOwnerQuery(api.opportunities.get, { id: id as Id<"opportunities"> });
  const target = opportunity ? applyTarget(opportunity) : null;

  useEffect(() => {
    if (go === "apply" && target) window.location.replace(target);
  }, [go, target]);

  if (opportunity === undefined) return <Loading />;
  if (opportunity === null) return <Empty>Opportunity not found.</Empty>;
  if (go === "apply" && target) return <p className="meta py-16 text-center">opening the application…</p>;

  const o = opportunity;
  const a = o.assessment;
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Link to="/opportunities" search={{ status: "all" }} className="meta no-underline">
          ← all opportunities
        </Link>
        <h1 className="text-xl font-semibold">{o.title}</h1>
        <p className="meta">
          {o.organization || "—"} · {o.kind}
          {o.location ? ` · ${o.location}` : ""}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Score score={a?.score ?? null} verdict={a?.verdict ?? null} />
          <Deadline deadline={o.deadline} verified={o.deadlineVerified} text={o.deadlineText} />
          <StatusTag status={o.status} />
        </div>
        {o.summary && <p className="max-w-prose text-sm">{o.summary}</p>}
        <div className="flex flex-wrap gap-2 pt-1">
          {target && (
            <Button asChild size="sm">
              <a href={target} target="_blank" rel="noreferrer">
                Apply →
              </a>
            </Button>
          )}
          {o.officialUrl && (
            <Button asChild size="sm" variant="outline">
              <a href={o.officialUrl} target="_blank" rel="noreferrer">
                Official page
              </a>
            </Button>
          )}
        </div>
      </div>

      <Section title="Status">
        <StatusControl opportunity={o} />
      </Section>

      {a ? (
        <Section
          title="Why it isn't 100"
          aside={
            a.referral !== "no" && a.referral !== "unknown" ? <span className="meta">referral {a.referral}</span> : null
          }
        >
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            {a.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ol>
          {a.requirements.length > 0 && (
            <table className="mt-4 w-full text-left text-sm">
              <thead>
                <tr className="label-caps">
                  <th className="py-1 pr-2 font-normal">requirement</th>
                  <th className="py-1 pr-2 font-normal">kind</th>
                  <th className="py-1 font-normal">status</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {a.requirements.map((r) => (
                  <tr key={r.text} title={r.note}>
                    <td className="py-1.5 pr-2">{r.text}</td>
                    <td className="meta py-1.5 pr-2">{r.kind}</td>
                    <td
                      className={`meta py-1.5 ${r.status === "met" ? "text-good" : r.status === "unmet" ? "text-bad" : ""}`}
                    >
                      {r.status}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {a.suggestedTrack && <p className="meta mt-3">suggested CV: {a.suggestedTrack}</p>}
        </Section>
      ) : (
        <Section title="Assessment">
          <p className="text-sm text-muted-foreground">
            Not scored yet — research failed. Send it to the bot again to retry.
          </p>
        </Section>
      )}

      {o.applySheet.length > 0 && (
        <Section title="Apply sheet">
          <dl className="divide-y">
            {o.applySheet.map((f) => (
              <div key={f.field} className="flex items-start justify-between gap-4 py-2">
                <div className="min-w-0">
                  <dt className="label-caps">{f.field}</dt>
                  <dd className="whitespace-pre-wrap text-sm">{f.answer}</dd>
                </div>
                <CopyButton value={f.answer} />
              </div>
            ))}
          </dl>
        </Section>
      )}

      <Section title="Facts">
        {o.facts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No facts gathered.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {o.facts.map((f) => (
              <li key={`${f.label}:${f.value}`}>
                <span className="label-caps">{f.label}</span>
                <p>
                  {f.value}{" "}
                  {f.sourceUrl ? (
                    <a href={f.sourceUrl} target="_blank" rel="noreferrer" className="meta">
                      source
                    </a>
                  ) : (
                    <span className="meta text-warn">unverified</span>
                  )}
                </p>
              </li>
            ))}
          </ul>
        )}
        {o.requiredDocuments.length > 0 && <p className="meta mt-3">documents: {o.requiredDocuments.join(", ")}</p>}
      </Section>

      <Section title="Sources">
        <ul className="space-y-1">
          {o.sources.map((s) => (
            <li key={s} className="meta truncate">
              <a href={s} target="_blank" rel="noreferrer">
                {s}
              </a>
            </li>
          ))}
        </ul>
        {o.intake.text && (
          <details className="mt-3">
            <summary className="meta cursor-pointer">what you sent</summary>
            <p className="mt-2 whitespace-pre-wrap text-sm">{o.intake.text}</p>
          </details>
        )}
      </Section>
    </div>
  );
}

export const Route = createFileRoute("/opportunities/$id")({
  validateSearch: (search: Record<string, unknown>): { go?: "apply" } => (search.go === "apply" ? { go: "apply" } : {}),
  component: OpportunityPage,
});
