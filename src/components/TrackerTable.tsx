/**
 * The tracker: opportunities saved for later or being prepared, as a table
 * edited in place. Requirements, to-dos and cost are the owner's to edit
 * (kept apart from the reviewer's output, see convex/model/review.ts); status
 * is a dropdown; rating and deadline come from the reviewer.
 */
import { Link } from "@tanstack/react-router";
import {
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_basic,
  tableFeatures,
  useTable,
  type SortingState,
} from "@tanstack/react-table";
import type { FunctionReturnType } from "convex/server";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { READINESS_LABELS, READINESS_RANK, STATUS_LABELS } from "../../convex/model/review";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { cn } from "#/lib/utils";
import { Empty, Loading, daysLeft, formatDate } from "#/components/ui-bits";

type Row = FunctionReturnType<typeof api.reviews.table>[number];
type Status = Doc<"opportunities">["status"];
type Edit = Parameters<ReturnType<typeof useOwnerMutation<typeof api.reviews.editTracker>>>[0]["edit"];

/** The status dropdown's order, and the status sort order. */
const STATUS_ORDER: ReadonlyArray<Status> = [
  "preparing",
  "later",
  "applied",
  "interviewing",
  "outcome",
  "assessed",
  "researched",
  "captured",
  "skipped",
];

const NO_DEADLINE = Number.MAX_SAFE_INTEGER;

/** The deadline to track: the current one while it's ahead, else the next cycle's. */
function trackedDeadline(row: Row, now = Date.now()): number | null {
  if (row.deadline !== null && row.deadline >= now) return row.deadline;
  return row.review?.nextDeadline?.deadline ?? null;
}

// ---- small pieces --------------------------------------------------------------

function useEdit(id: Id<"opportunities">) {
  const edit = useOwnerMutation(api.reviews.editTracker);
  const [error, setError] = useState<string | null>(null);
  const run = (e: Edit) => {
    setError(null);
    void edit({ id, edit: e }).catch((err) => setError(errorMessage(err)));
  };
  return { run, error };
}

function Chip({
  children,
  active,
  dot,
  muted,
  onClick,
}: {
  children: ReactNode;
  active?: boolean;
  dot?: boolean;
  muted?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={active}
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 border px-1.5 py-0.5 text-left text-xs leading-snug hover:bg-background",
        active && "bg-background text-foreground",
        muted && "text-muted-foreground",
      )}
    >
      {dot && <span aria-label="met" className="size-1.5 shrink-0 rounded-full bg-good" />}
      <span className="truncate">{children}</span>
    </button>
  );
}

/** An inline "+ add" that turns into a text box; Enter adds, Escape cancels. */
function AddItem({ placeholder, onAdd }: { placeholder: string; onAdd: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (!open)
    return (
      <button type="button" className="meta px-1 hover:text-foreground" onClick={() => setOpen(true)}>
        + add
      </button>
    );
  const submit = () => {
    if (text.trim()) onAdd(text.trim());
    setText("");
    setOpen(false);
  };
  return (
    <input
      autoFocus
      value={text}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={submit}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") submit();
        if (e.key === "Escape") {
          setText("");
          setOpen(false);
        }
      }}
      className="w-full border bg-background px-1.5 py-0.5 text-xs outline-none focus:border-foreground"
    />
  );
}

/** The expanded briefing, right under the tag it belongs to. */
function Briefing({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-1 w-full space-y-1.5 border border-dashed bg-background p-2 text-xs">
      <div className="whitespace-pre-wrap break-words">{children}</div>
      {actions && <div className="flex flex-wrap gap-x-3 gap-y-1">{actions}</div>}
    </div>
  );
}

const linkButton = "meta hover:text-foreground";
/** An action that starts work (review now): a link with a dashed underline, so it reads as clickable. */
const actionLink =
  "meta text-foreground underline decoration-dashed decoration-muted-foreground underline-offset-4 hover:decoration-foreground";

const SHOWN = 4;

/** Stacked tags, one expandable at a time (its details open right under it), a "+k more" toggle and an add box. */
function TagCell<T>({
  items,
  keyOf,
  chip,
  briefing,
  onAdd,
  addPlaceholder,
  error,
}: {
  items: ReadonlyArray<T>;
  keyOf: (item: T) => string;
  chip: (item: T, open: boolean, toggle: () => void) => ReactNode;
  briefing: (item: T, close: () => void) => ReactNode;
  onAdd: (text: string) => void;
  addPlaceholder: string;
  error: string | null;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, SHOWN);
  return (
    <div className="min-w-0">
      <ul className="flex flex-col items-start gap-1">
        {shown.map((item) => {
          const key = keyOf(item);
          return (
            <li key={key} className="w-full">
              {chip(item, open === key, () => setOpen(open === key ? null : key))}
              {open === key && <div className="mt-1">{briefing(item, () => setOpen(null))}</div>}
            </li>
          );
        })}
      </ul>
      <div className="mt-1 flex flex-wrap items-center gap-x-2">
        {items.length > SHOWN && (
          <button type="button" className={linkButton} onClick={() => setAll(!all)}>
            {all ? "less" : `+${items.length - SHOWN} more`}
          </button>
        )}
        <AddItem placeholder={addPlaceholder} onAdd={onAdd} />
      </div>
      {error && <p className="meta mt-1 text-bad">{error}</p>}
    </div>
  );
}

// ---- cells ----------------------------------------------------------------------

function RequirementsCell({ row }: { row: Row }) {
  const { run, error } = useEdit(row._id);
  return (
    <TagCell
      items={row.requirements}
      keyOf={(r) => r.text}
      addPlaceholder="a requirement…"
      onAdd={(text) => run({ op: "addRequirement", text })}
      error={error}
      chip={(r, open, toggle) => (
        <Chip dot={r.met} muted={r.met} active={open} onClick={toggle}>
          {r.text}
        </Chip>
      )}
      briefing={(r, close) => (
        <Briefing
          actions={
            <>
              <button
                type="button"
                className={linkButton}
                onClick={() => run({ op: "setRequirementMet", text: r.text, met: !r.met })}
              >
                {r.met ? "mark not met" : "mark met"}
              </button>
              <button
                type="button"
                className={linkButton}
                onClick={() => {
                  close();
                  run({ op: "removeRequirement", text: r.text });
                }}
              >
                remove
              </button>
            </>
          }
        >
          <p className="font-medium">{r.text}</p>
          <p className="meta">
            {r.own ? "added by you" : `${r.kind} requirement`} · {r.met ? "met" : "not met yet"}
          </p>
          {r.note && <p>{r.note}</p>}
        </Briefing>
      )}
    />
  );
}

function TodosCell({ row }: { row: Row }) {
  const { run, error } = useEdit(row._id);
  return (
    <TagCell
      items={row.todos}
      keyOf={(t) => t.text}
      addPlaceholder="something to do…"
      onAdd={(text) => run({ op: "addTodo", text })}
      error={error}
      chip={(t, open, toggle) => (
        <Chip active={open} onClick={toggle}>
          {t.priority === "high" && !t.own ? "! " : ""}
          {t.text}
        </Chip>
      )}
      briefing={(t, close) => (
        <Briefing
          actions={
            <button
              type="button"
              className={linkButton}
              onClick={() => {
                close();
                run({ op: "removeTodo", text: t.text });
              }}
            >
              done / remove
            </button>
          }
        >
          <p className="font-medium">{t.text}</p>
          <p className="meta">{t.own ? "added by you" : `${t.priority} priority · from the reviewer`}</p>
          {t.detail && <p>{t.detail}</p>}
        </Briefing>
      )}
    />
  );
}

function StatusCell({ row }: { row: Row }) {
  const setStatus = useOwnerMutation(api.opportunities.setStatus);
  const [error, setError] = useState<string | null>(null);
  return (
    <div>
      <select
        aria-label="Status"
        value={row.status}
        onChange={(e) =>
          void setStatus({ id: row._id, status: e.target.value as Status }).catch((err) => setError(errorMessage(err)))
        }
        className="w-full"
      >
        {STATUS_ORDER.map((s) => (
          <option key={s} value={s}>
            {STATUS_LABELS[s]}
          </option>
        ))}
      </select>
      {error && <p className="meta mt-1 text-bad">{error}</p>}
    </div>
  );
}

function ReadinessCell({ row }: { row: Row }) {
  const reviewNow = useOwnerMutation(api.reviews.reviewNow);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const r = row.review;
  const action = row.reviewing ? (
    <span className="meta">reviewing…</span>
  ) : (
    <button
      type="button"
      className={actionLink}
      onClick={() => void reviewNow({ id: row._id }).catch((err) => setError(errorMessage(err)))}
    >
      review now
    </button>
  );
  if (!r)
    return (
      <div className="space-y-1">
        <p className="meta">not reviewed</p>
        {action}
        {error && <p className="meta text-bad">{error}</p>}
      </div>
    );
  return (
    <div>
      <Chip active={open} onClick={() => setOpen(!open)}>
        <span className={cn(r.readiness === "ready" && "text-good", r.readiness === "longShot" && "text-bad")}>
          {READINESS_LABELS[r.readiness]}
        </span>
        <span className="font-mono text-muted-foreground"> · {r.chance}</span>
      </Chip>
      {open && (
        <Briefing actions={action}>
          <p>{r.summary}</p>
          <p className="meta">
            {r.chance}/100 today · reviewed {formatDate(r.reviewedAt)}
          </p>
        </Briefing>
      )}
      {!open && row.reviewing && <p className="meta mt-1">reviewing…</p>}
      {error && <p className="meta mt-1 text-bad">{error}</p>}
    </div>
  );
}

function DaysChip({ deadline }: { deadline: number }) {
  const days = daysLeft(deadline);
  return (
    <span
      className={cn(
        "inline-block border px-1.5 py-0.5 font-mono text-xs tabular-nums whitespace-nowrap",
        days < 0 && "text-muted-foreground",
        days >= 0 && days <= 7 && "border-bad text-bad",
        days > 7 && days <= 30 && "border-warn text-warn",
      )}
    >
      {days < 0 ? "closed" : days === 0 ? "today" : `${days}d left`}
    </span>
  );
}

function DeadlineCell({ row }: { row: Row }) {
  const next = row.review?.nextDeadline ?? null;
  const current = row.deadline;
  const showNext = next && (current === null || daysLeft(current) < 0);
  return (
    <div className="space-y-1">
      {current !== null ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <DaysChip deadline={current} />
          <span className="meta whitespace-nowrap">
            {formatDate(current)}
            {row.deadlineVerified ? "" : " ⚠"}
          </span>
        </div>
      ) : (
        <p className="meta">{row.deadlineText ? `“${row.deadlineText}” ⚠` : "no deadline"}</p>
      )}
      {showNext && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="label-caps">next</span>
          {next.deadline !== null ? (
            <>
              <DaysChip deadline={next.deadline} />
              <span className="meta whitespace-nowrap" title={next.text}>
                {formatDate(next.deadline)}
                {next.verified ? "" : " ⚠"}
              </span>
            </>
          ) : (
            <span className="meta">{next.text}</span>
          )}
        </div>
      )}
    </div>
  );
}

function CostCell({ row }: { row: Row }) {
  const { run, error } = useEdit(row._id);
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(row.cost.text);
  const reviewer = row.cost.reviewer;
  if (editing)
    return (
      <div className="space-y-1">
        <textarea
          autoFocus
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setEditing(false);
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              run({ op: "setCostNote", note: text });
              setEditing(false);
            }
          }}
          className="w-full border bg-background p-1.5 text-xs outline-none focus:border-foreground"
        />
        <div className="flex flex-wrap gap-x-3">
          <button
            type="button"
            className={linkButton}
            onClick={() => {
              run({ op: "setCostNote", note: text });
              setEditing(false);
            }}
          >
            save
          </button>
          <button type="button" className={linkButton} onClick={() => setEditing(false)}>
            cancel
          </button>
          {row.cost.own && reviewer && (
            <button
              type="button"
              className={linkButton}
              onClick={() => {
                run({ op: "setCostNote", note: null });
                setEditing(false);
              }}
            >
              use the reviewer's
            </button>
          )}
        </div>
      </div>
    );
  return (
    <div className="space-y-1">
      <button
        type="button"
        title="Edit"
        className="block w-full text-left text-xs hover:bg-background"
        onClick={() => {
          setText(row.cost.text);
          setEditing(true);
        }}
      >
        {row.cost.text || <span className="meta">not found · add</span>}
      </button>
      {reviewer && reviewer.waiver && (
        <p className={cn("meta", reviewer.waiverApplies === "yes" && "text-good")}>
          waiver{" "}
          {reviewer.waiverApplies === "yes"
            ? "applies"
            : reviewer.waiverApplies === "no"
              ? "doesn't apply"
              : "may apply"}
        </p>
      )}
      {reviewer && (
        <button type="button" className={linkButton} onClick={() => setOpen(!open)}>
          {open ? "hide breakdown" : "breakdown"}
        </button>
      )}
      {open && reviewer && (
        <Briefing>
          <p>Application fee: {reviewer.applicationFee || "not found"}</p>
          {reviewer.otherFees && <p>Other costs: {reviewer.otherFees}</p>}
          <p>Fee waiver: {reviewer.waiver || "none found"}</p>
          {reviewer.sourceUrl && (
            <a href={reviewer.sourceUrl} target="_blank" rel="noreferrer" className="meta">
              source
            </a>
          )}
          {row.cost.own && <p className="meta">Your note is shown instead of the reviewer's summary.</p>}
        </Briefing>
      )}
      {error && <p className="meta text-bad">{error}</p>}
    </div>
  );
}

// ---- the table --------------------------------------------------------------------

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { basic: sortFn_basic },
});
const helper = createColumnHelper<typeof features, Row>();

const columns = helper.columns([
  helper.accessor("title", {
    id: "opportunity",
    header: "Opportunity",
    enableSorting: false,
    cell: ({ row }) => (
      <div className="min-w-0">
        <Link
          to="/opportunities/$id"
          params={{ id: row.original._id }}
          className="line-clamp-3 font-medium break-words"
          title={row.original.title}
        >
          {row.original.title}
        </Link>
        {row.original.organization && <p className="meta truncate">{row.original.organization}</p>}
      </div>
    ),
  }),
  helper.display({
    id: "requirements",
    header: "Requirements",
    cell: ({ row }) => <RequirementsCell row={row.original} />,
  }),
  helper.display({ id: "todos", header: "To do", cell: ({ row }) => <TodosCell row={row.original} /> }),
  helper.accessor((row) => STATUS_ORDER.indexOf(row.status), {
    id: "status",
    header: "Status",
    sortFn: "basic",
    cell: ({ row }) => <StatusCell row={row.original} />,
  }),
  helper.accessor(
    (row) => (row.review ? READINESS_RANK[row.review.readiness] * 1000 - row.review.chance : NO_DEADLINE),
    {
      id: "rating",
      header: "Rating",
      sortFn: "basic",
      cell: ({ row }) => <ReadinessCell row={row.original} />,
    },
  ),
  helper.accessor((row) => trackedDeadline(row) ?? NO_DEADLINE, {
    id: "deadline",
    header: "Deadline",
    sortFn: "basic",
    cell: ({ row }) => <DeadlineCell row={row.original} />,
  }),
  helper.display({ id: "cost", header: "Cost", cell: ({ row }) => <CostCell row={row.original} /> }),
]);

const WIDTHS: Record<string, string> = {
  opportunity: "w-44 min-w-44 max-w-44 sm:w-56 sm:min-w-56 sm:max-w-56",
  // Fixed widths: long tags are cut at the column's edge and read in full when opened.
  requirements: "w-64 min-w-64 max-w-64",
  todos: "w-60 min-w-60 max-w-60",
  status: "min-w-44",
  rating: "min-w-36",
  deadline: "min-w-40",
  cost: "min-w-52",
};

const EMPTY: Array<Row> = [];

export function TrackerTable() {
  const rows = useOwnerQuery(api.reviews.table, {});
  const [sorting, setSorting] = useState<SortingState>([{ id: "rating", desc: false }]);
  const table = useTable({
    features,
    columns,
    data: rows ?? EMPTY,
    state: { sorting },
    onSortingChange: setSorting,
    getRowId: (row) => row._id,
  });

  if (rows === undefined) return <Loading />;
  if (rows.length === 0)
    return (
      <Empty>
        Nothing saved for later or being prepared. Use “saved for later” on an opportunity, or 🗓 on Telegram.
      </Empty>
    );

  return (
    <div className="tracker panel overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => {
                const sorted = header.column.getIsSorted();
                const pinned = header.column.id === "opportunity";
                return (
                  <th
                    key={header.id}
                    scope="col"
                    aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                    className={cn(
                      "label-caps border-r border-b bg-card px-3 py-2 text-left align-bottom font-normal last:border-r-0",
                      WIDTHS[header.column.id],
                      pinned && "sticky left-0 z-20",
                    )}
                  >
                    {header.column.getCanSort() ? (
                      <button
                        type="button"
                        onClick={header.column.getToggleSortingHandler()}
                        className="inline-flex items-center gap-1 uppercase hover:text-foreground"
                      >
                        <table.FlexRender header={header} />
                        <span aria-hidden className="font-mono">
                          {sorted === "asc" ? "↑" : sorted === "desc" ? "↓" : "↕"}
                        </span>
                      </button>
                    ) : (
                      <table.FlexRender header={header} />
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id} className="group">
              {row.getAllCells().map((cell) => (
                <td
                  key={cell.id}
                  className={cn(
                    "border-r border-b px-3 py-2.5 align-top last:border-r-0",
                    WIDTHS[cell.column.id],
                    cell.column.id === "opportunity" && "sticky left-0 z-10 bg-card",
                  )}
                >
                  <table.FlexRender cell={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
