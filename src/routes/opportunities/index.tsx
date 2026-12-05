import { createFileRoute, Link } from "@tanstack/react-router";
import { api } from "../../../convex/_generated/api";
import { useOwnerQuery } from "#/lib/convex";
import { Deadline, Empty, Loading, Score, StatusTag } from "#/components/ui-bits";

const FILTERS = ["all", "assessed", "preparing", "applied", "interviewing", "captured", "skipped", "outcome"] as const;
type Filter = (typeof FILTERS)[number];

function Opportunities() {
  const { status } = Route.useSearch();
  const rows = useOwnerQuery(api.opportunities.list, status === "all" ? {} : { status });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Link
            key={f}
            to="/opportunities"
            search={{ status: f }}
            className="tap meta rounded-sm border px-2 py-1 no-underline hover:text-foreground"
            activeProps={{ className: "bg-card text-foreground" }}
          >
            {f}
          </Link>
        ))}
      </div>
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
    </div>
  );
}

export const Route = createFileRoute("/opportunities/")({
  validateSearch: (search: Record<string, unknown>): { status: Filter } => ({
    status: FILTERS.includes(search.status as Filter) ? (search.status as Filter) : "all",
  }),
  component: Opportunities,
});
