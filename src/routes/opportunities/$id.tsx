import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { api } from "../../../convex/_generated/api";
import { applyTarget } from "#/lib/apply";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { ApplicationPanel } from "#/components/ApplicationPanel";
import { Deadline, Empty, formatDate, Item, ItemList, Loading, Score, Section, StatusTag } from "#/components/ui-bits";
import {
  READINESS_LABELS,
  STATUS_LABELS,
  TRACKED_STATUSES,
  trackerCost,
  trackerTodos,
} from "../../../convex/model/review";

type Opportunity = Doc<"opportunities">;
const STATUSES: ReadonlyArray<Opportunity["status"]> = [
  "assessed",
  "preparing",
  "later",
  "applied",
  "interviewing",
  "outcome",
  "skipped",
];

const OUTCOMES: ReadonlyArray<NonNullable<Opportunity["outcome"]>> = ["accepted", "rejected", "expired"];

type Origin = {
  source: Opportunity["intake"]["source"];
  text: string;
  receivedAt: number | null;
  imageUrl: string | null;
};

const ORIGIN_LABELS: Record<Origin["source"], string> = {
  telegram: "sent on Telegram",
  web: "pasted on the web",
  chat: "sent in chat",
  discovery: "found by discovery",
};

/** The message or screenshot that started the research, so it can be checked against what was found. */
function Origins({ origins }: { origins: ReadonlyArray<Origin> }) {
  if (!origins.some((x) => x.text || x.imageUrl)) return null;
  return (
    <Section title="What started this">
      <ItemList>
        {origins.map((x, i) => (
          <Item
            key={i}
            label={ORIGIN_LABELS[x.source]}
            title={x.receivedAt ? formatDate(x.receivedAt) : i === 0 ? "original" : "later"}
          >
            {x.imageUrl && (
              <a href={x.imageUrl} target="_blank" rel="noreferrer" className="mb-2 block w-fit">
                <img
                  src={x.imageUrl}
                  alt="Screenshot you sent"
                  loading="lazy"
                  className="max-h-80 max-w-full rounded-sm border object-contain"
                />
              </a>
            )}
            {x.text && <p className="whitespace-pre-wrap break-words text-sm">{x.text}</p>}
          </Item>
        ))}
      </ItemList>
    </Section>
  );
}

/** Why an opportunity isn't scored, when research is retried next, and a button to retry now. */
function ResearchRetry({ id }: { id: Id<"opportunities"> }) {
  const failure = useOwnerQuery(api.failures.forOpportunity, { id });
  const retry = useOwnerMutation(api.failures.retryNow);
  const [error, setError] = useState<string | null>(null);
  if (failure === undefined) return null;
  if (failure === null) {
    return (
      <p className="text-sm text-muted-foreground">
        Not scored yet — research failed. Send it to the bot again to retry.
      </p>
    );
  }
  const when =
    failure.status === "retrying"
      ? "Retrying now…"
      : failure.status === "gaveUp"
        ? `Gave up after ${failure.tries} tries.`
        : failure.nextRetryAt
          ? `I'll retry automatically around ${new Date(failure.nextRetryAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" })}.`
          : "";
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        Not scored yet — research failed ({failure.tries} {failure.tries === 1 ? "try" : "tries"}). {when}
      </p>
      <details>
        <summary className="meta cursor-pointer">why it failed</summary>
        <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-xs">{failure.error}</pre>
      </details>
      {failure.status !== "retrying" && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void retry({ id: failure._id }).catch((e) => setError(errorMessage(e)))}
        >
          Retry research now
        </Button>
      )}
      {error && <p className="meta text-bad">{error}</p>}
    </div>
  );
}

function StatusControl({ opportunity }: { opportunity: Opportunity }) {
  const setStatus = useOwnerMutation(api.opportunities.setStatus);
  const [error, setError] = useState<string | null>(null);
  const [choosingOutcome, setChoosingOutcome] = useState(false);
  const run = (status: Opportunity["status"], outcome?: NonNullable<Opportunity["outcome"]>) =>
    void setStatus({ id: opportunity._id, status, outcome })
      .then(() => setChoosingOutcome(false))
      .catch((e) => setError(errorMessage(e)));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            disabled={s === opportunity.status && s !== "outcome"}
            className="meta rounded-sm border px-2 py-1 hover:text-foreground disabled:bg-card disabled:text-foreground"
            onClick={() => (s === "outcome" ? setChoosingOutcome(true) : run(s))}
          >
            {s === "outcome" && opportunity.outcome ? `outcome: ${opportunity.outcome}` : STATUS_LABELS[s]}
          </button>
        ))}
        {error && <span className="meta text-bad">{error}</span>}
      </div>
      {choosingOutcome && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="meta">how did it end?</span>
          {OUTCOMES.map((o) => (
            <button
              key={o}
              type="button"
              className="meta rounded-sm border px-2 py-1 hover:text-foreground"
              onClick={() => run("outcome", o)}
            >
              {o}
            </button>
          ))}
          <button type="button" className="meta" onClick={() => setChoosingOutcome(false)}>
            cancel
          </button>
        </div>
      )}
    </div>
  );
}

/** The reviewer's findings: readiness, what to do, next deadline and costs, with "review now". */
function ReviewSection({ opportunity: o }: { opportunity: Opportunity }) {
  const status = useOwnerQuery(api.reviews.status, { id: o._id });
  const reviewNow = useOwnerMutation(api.reviews.reviewNow);
  const [error, setError] = useState<string | null>(null);
  const r = o.review;
  if (!r && !TRACKED_STATUSES.includes(o.status)) return null;
  const reviewing = status?.reviewing ?? false;
  const todos = trackerTodos(r, o.tracker);
  const cost = trackerCost(r, o.tracker);
  const action = (
    <Button
      size="sm"
      variant="outline"
      disabled={reviewing}
      onClick={() => {
        setError(null);
        void reviewNow({ id: o._id }).catch((e) => setError(errorMessage(e)));
      }}
    >
      {reviewing ? "reviewing…" : r ? "Review again" : "Review now"}
    </Button>
  );
  return (
    <Section title="Review" aside={action}>
      {error && <p className="meta mb-2 text-bad">{error}</p>}
      {status?.failure && !reviewing && (
        <p className="meta mb-2 text-bad">
          Last review failed; I'll retry automatically. {status.failure.error.slice(0, 200)}
        </p>
      )}
      {!r ? (
        <p className="text-sm text-muted-foreground">
          Not reviewed yet. The reviewer lists what to do to reach about an 80% chance, finds next cycle's deadline when
          this one has passed, and checks the fees and waivers. It runs daily; or review it now.
        </p>
      ) : (
        <div className="space-y-4">
          <div>
            <p className="text-sm">
              <span className="font-semibold">{READINESS_LABELS[r.readiness]}</span>{" "}
              <span className="meta">
                · {r.chance}/100 today · reviewed {formatDate(r.reviewedAt)}
              </span>
            </p>
            <p className="max-w-prose text-sm">{r.summary}</p>
          </div>
          {todos.length > 0 && (
            <div>
              <h3 className="label-caps mb-2">to get to ~80%</h3>
              <ItemList>
                {todos.map((t) => (
                  <Item key={t.text} label={t.own ? "yours" : t.priority} title={t.text}>
                    {t.detail || null}
                  </Item>
                ))}
              </ItemList>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <h3 className="label-caps mb-1">next deadline</h3>
              {r.nextDeadline ? (
                <p className="text-sm">
                  {r.nextDeadline.deadline !== null ? formatDate(r.nextDeadline.deadline) : r.nextDeadline.text}
                  {!r.nextDeadline.verified && <span className="meta text-warn"> ⚠ unverified</span>}
                  {r.nextDeadline.sourceUrl && (
                    <>
                      {" "}
                      <a href={r.nextDeadline.sourceUrl} target="_blank" rel="noreferrer" className="meta">
                        source
                      </a>
                    </>
                  )}
                </p>
              ) : (
                <p className="meta">
                  {o.deadline !== null && o.deadline > Date.now() ? "current deadline still ahead" : "not found"}
                </p>
              )}
            </div>
            <div>
              <h3 className="label-caps mb-1">costs</h3>
              <p className="text-sm">{cost.text || "not found"}</p>
              {r.costs.waiver && (
                <p className="meta">
                  waiver: {r.costs.waiver} (
                  {r.costs.waiverApplies === "yes"
                    ? "applies to you"
                    : r.costs.waiverApplies === "no"
                      ? "doesn't apply"
                      : "may apply"}
                  )
                </p>
              )}
            </div>
          </div>
          <p className="meta">
            Edit requirements, to-dos and costs in the{" "}
            <Link to="/opportunities" search={{ status: "all", view: "table" }}>
              tracker
            </Link>
            .
          </p>
        </div>
      )}
    </Section>
  );
}

type DoAction = "prepare" | "later" | "review";
const DONE_NOTICE: Record<DoAction, string> = {
  prepare: "Preparing your application…",
  later: "Saved for later.",
  review: "Reviewing… the results appear below in a minute.",
};

/**
 * Runs the action a Telegram link asked for (`?do=later` etc.) once, then
 * drops it from the URL so a reload doesn't repeat it.
 */
function useDoAction(id: Id<"opportunities">, action: DoAction | undefined, ready: boolean) {
  const navigate = useNavigate();
  const setStatus = useOwnerMutation(api.opportunities.setStatus);
  const prepare = useOwnerMutation(api.applications.prepare);
  const reviewNow = useOwnerMutation(api.reviews.reviewNow);
  const done = useRef(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  useEffect(() => {
    if (!action || !ready || done.current) return;
    done.current = true;
    const run =
      action === "later"
        ? setStatus({ id, status: "later" })
        : action === "prepare"
          ? prepare({ id })
          : reviewNow({ id });
    void Promise.resolve(run)
      .then(() => setNotice({ text: DONE_NOTICE[action], error: false }))
      .catch((e) => setNotice({ text: errorMessage(e), error: true }))
      .finally(() => void navigate({ to: "/opportunities/$id", params: { id }, search: {}, replace: true }));
  }, [action, ready, id, navigate, setStatus, prepare, reviewNow]);
  return notice;
}

/** ⚠ next to a report field no fetched page backed up. */
function Unverified({ o, field }: { o: Opportunity; field: NonNullable<Opportunity["unverifiedFields"]>[number] }) {
  return o.unverifiedFields?.includes(field) ? (
    <span className="meta text-warn" title="Not found on any page that was read">
      {" "}
      ⚠ unverified
    </span>
  ) : null;
}

function OpportunityPage() {
  const { id } = Route.useParams();
  const { go, do: doAction } = Route.useSearch();
  const opportunity = useOwnerQuery(api.opportunities.get, { id: id as Id<"opportunities"> });
  const target = opportunity ? applyTarget(opportunity) : null;
  const notice = useDoAction(id as Id<"opportunities">, doAction, !!opportunity);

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
        {notice && <p className={notice.error ? "meta text-bad" : "meta text-good"}>{notice.text}</p>}
        <h1 className="text-xl font-semibold">{o.title}</h1>
        <p className="meta">
          {o.organization || "—"} · {o.kind}
          {o.location ? ` · ${o.location}` : ""}
          {o.location && <Unverified o={o} field="location" />}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Score score={a?.score ?? null} verdict={a?.verdict ?? null} />
          <Deadline deadline={o.deadline} verified={o.deadlineVerified} text={o.deadlineText} />
          <StatusTag status={o.status} />
        </div>
        {o.summary && (
          <p className="max-w-prose text-sm">
            {o.summary}
            <Unverified o={o} field="summary" />
          </p>
        )}
        {o.funding && (
          <p className="meta">
            funding: {o.funding}
            <Unverified o={o} field="funding" />
          </p>
        )}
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
          {target && <Unverified o={o} field="applyMethod" />}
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
          <ol className="list-decimal space-y-3 pl-5 text-sm leading-relaxed">
            {a.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ol>
          {a.requirements.length > 0 && (
            <div className="mt-6">
              <h3 className="label-caps mb-3">requirements</h3>
              <ItemList>
                {a.requirements.map((r) => (
                  <Item
                    key={r.text}
                    label={r.kind}
                    title={r.text}
                    meta={
                      <span className={r.status === "met" ? "text-good" : r.status === "unmet" ? "text-bad" : ""}>
                        {r.status}
                      </span>
                    }
                  >
                    {r.note || null}
                  </Item>
                ))}
              </ItemList>
            </div>
          )}
          {a.suggestedTrack && <p className="meta mt-3">suggested CV: {a.suggestedTrack}</p>}
        </Section>
      ) : (
        <Section title="Assessment">
          <ResearchRetry id={o._id} />
        </Section>
      )}

      <ReviewSection opportunity={o} />

      <ApplicationPanel opportunity={o} />

      <Section title="Facts">
        {o.facts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No facts gathered.</p>
        ) : (
          <ItemList>
            {o.facts.map((f) => (
              <Item
                key={`${f.label}:${f.value}`}
                label={f.label}
                title={f.value}
                meta={
                  f.sourceUrl ? (
                    <a href={f.sourceUrl} target="_blank" rel="noreferrer">
                      source
                    </a>
                  ) : (
                    <span className="text-warn">unverified</span>
                  )
                }
              />
            ))}
          </ItemList>
        )}
        {o.requiredDocuments.length > 0 && (
          <p className="meta mt-3">
            documents: {o.requiredDocuments.join(", ")}
            <Unverified o={o} field="requiredDocuments" />
          </p>
        )}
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
      </Section>

      <Origins origins={o.origins} />
    </div>
  );
}

export const Route = createFileRoute("/opportunities/$id")({
  validateSearch: (search: Record<string, unknown>): { go?: "apply"; do?: DoAction } => ({
    ...(search.go === "apply" ? { go: "apply" as const } : {}),
    ...(search.do === "prepare" || search.do === "later" || search.do === "review" ? { do: search.do } : {}),
  }),
  component: OpportunityPage,
});
