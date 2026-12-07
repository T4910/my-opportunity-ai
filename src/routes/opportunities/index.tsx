import { createFileRoute, Link } from "@tanstack/react-router";
import { api } from "../../../convex/_generated/api";
import { useOwnerQuery } from "#/lib/convex";
import { STATUS_LABELS } from "../../../convex/model/review";
import { cn } from "#/lib/utils";
import { Deadline, Empty, Loading, Score, StatusTag } from "#/components/ui-bits";
import { TrackerTable } from "#/components/TrackerTable";
import { Checklist } from "#/components/Checklist";

const FILTERS = [
  "all",
  "assessed",
  "preparing",
  "later",
  "applied",
  "interviewing",
  "captured",
  "skipped",
  "outcome",
] as const;
type Filter = (typeof FILTERS)[number];

const VIEWS = ["list", "table", "checklist"] as const;
type View = (typeof VIEWS)[number];
const VIEW_LABELS: Record<View, string> = { list: "List", table: "Tracker", checklist: "Checklist" };

function ViewSwitch({ view, status }: { view: View; status: Filter }) {
  return (
    <div role="group" aria-label="View" className="flex shrink-0 border">
      {VIEWS.map((v) => (
        <Link
          key={v}
          to="/opportunities"
          search={{ status, view: v }}
          aria-current={v === view ? "page" : undefined}
          className={cn(
            "tap meta px-2.5 py-1 no-underline hover:text-foreground",
            v !== VIEWS[0] && "border-l",
            v === view && "bg-card text-foreground",
          )}
        >
          {VIEW_LABELS[v]}
        </Link>
      ))}
    </div>
  );
}

function Opportunities() {
  const { status, view = "list" } = Route.useSearch();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <ViewSwitch view={view} status={status} />
        {view === "list" ? (
          <div className="flex flex-wrap gap-2 sm:justify-end">
            {FILTERS.map((f) => (
              <Link
                key={f}
                to="/opportunities"
                search={{ status: f, view }}
                className="tap meta rounded-sm border px-2 py-1 no-underline hover:text-foreground"
                activeProps={{ className: "bg-card text-foreground" }}
                activeOptions={{ includeSearch: true }}
              >
                {f === "all" ? f : STATUS_LABELS[f]}
              </Link>
            ))}
          </div>
        ) : (
          <p className="meta self-center">
            {view === "table" ? "saved for later and preparing" : "what to do to raise your chances"}
          </p>
        )}
      </div>
      {view === "table" ? <TrackerTable /> : view === "checklist" ? <Checklist /> : <OpportunityList status={status} />}
    </div>
  );
}

function OpportunityList({ status }: { status: Filter }) {
  const rows = useOwnerQuery(api.opportunities.list, status === "all" ? {} : { status });
  return (
    <>
      {rows === undefined ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty>Nothing here yet. Paste a post in the Inbox or forward one to the bot.</Empty>
      ) : (
        <ul className="panel divide-y">
          {rows.map((o) => (
            <li key={o._id}>
              <Link
                to="/opportunities/$id"
                params={{ id: o._id }}
                className="flex flex-col gap-1 px-4 py-3 no-underline hover:bg-background sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium">{o.title}</p>
                  <p className="meta truncate">
                    {o.organization || "—"} · {o.kind}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <Score score={o.score} verdict={o.verdict} />
                  <Deadline deadline={o.deadline} verified={o.deadlineVerified} />
                  {/* Own line on phones so every row looks the same. */}
                  <span className="w-full sm:w-auto">
                    <StatusTag status={o.status} />
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export const Route = createFileRoute("/opportunities/")({
  /** `view` is left out of URLs for the default list. */
  validateSearch: (search: Record<string, unknown>): { status: Filter; view?: View } => ({
    status: FILTERS.includes(search.status as Filter) ? (search.status as Filter) : "all",
    ...(search.view === "table" || search.view === "checklist" ? { view: search.view } : {}),
  }),
  component: Opportunities,
});
