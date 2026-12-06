/**
 * The checklist: things to do that raise the chances across the
 * opportunities on file, from the reviewer (convex/checklist.ts) plus the
 * owner's own. A table on wide screens; each row stacks on a phone
 * (sections.css, `.checklist`).
 */
import { createFileRoute, Link } from "@tanstack/react-router";
import type { FunctionReturnType } from "convex/server";
import { X } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { parseDeadline } from "../../convex/model/text";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Empty, Loading, Score, Section, daysLeft, formatDate } from "#/components/ui-bits";
import { cn } from "#/lib/utils";

type List = NonNullable<FunctionReturnType<typeof api.checklist.list>>;
type Row = List["open"][number];
type Kind = Doc<"checklist">["kind"];

const KINDS: ReadonlyArray<Kind> = [
  "exam",
  "certificate",
  "program",
  "experience",
  "leadership",
  "conference",
  "publication",
  "document",
  "other",
];

function DoBy({ row }: { row: Row }) {
  if (row.doBy === null)
    return (
      <div className="space-y-1">
        <span className="meta">no date</span>
        {row.doByText && <p className="text-xs text-muted-foreground">{row.doByText}</p>}
      </div>
    );
  const days = daysLeft(row.doBy);
  const label = days < 0 ? `${-days}d late` : days === 0 ? "today" : `in ${days}d`;
  return (
    <div className="space-y-1">
      <div
        className={cn(
          "meta whitespace-nowrap",
          !row.done && days < 0 && "text-bad",
          !row.done && days >= 0 && days <= 14 && "text-warn",
        )}
      >
        {formatDate(row.doBy)} · {row.done ? "done" : label}
      </div>
      {row.doByText && <p className="text-xs text-muted-foreground">{row.doByText}</p>}
    </div>
  );
}

function TaskCell({ row }: { row: Row }) {
  const [open, setOpen] = useState(false);
  const more = row.detail !== "";
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="border px-1.5 py-0.5 font-mono text-[0.7rem] text-muted-foreground">{row.kind}</span>
        {row.source === "owner" && <span className="meta">yours</span>}
        {row.priority === "high" && row.source === "reviewer" && !row.done && (
          <span className="meta text-foreground">high priority</span>
        )}
      </div>
      {more ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={cn(
            "text-left font-medium underline decoration-dashed decoration-muted-foreground underline-offset-4 hover:decoration-foreground",
            row.done && "text-muted-foreground line-through",
          )}
        >
          {row.task}
        </button>
      ) : (
        <p className={cn("font-medium", row.done && "text-muted-foreground line-through")}>{row.task}</p>
      )}
      {open && <p className="border-l-2 pl-2.5 text-sm text-muted-foreground">{row.detail}</p>}
      {row.via && (
        <p className="text-xs text-muted-foreground">
          by taking{" "}
          <Link to="/opportunities/$id" params={{ id: row.via.id }} className="text-foreground">
            {row.via.title}
          </Link>
        </p>
      )}
    </div>
  );
}

function Helps({ row }: { row: Row }) {
  if (row.helps.length === 0) return <span className="meta">—</span>;
  return (
    <ul className="space-y-1.5">
      {row.helps.map((o) => (
        <li key={o.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
          <Link to="/opportunities/$id" params={{ id: o.id }} className="min-w-0 text-sm">
            {o.title}
          </Link>
          <Score score={o.score} verdict={o.verdict} />
        </li>
      ))}
    </ul>
  );
}

function Rows({ rows }: { rows: ReadonlyArray<Row> }) {
  const setDone = useOwnerMutation(api.checklist.setDone);
  const dismiss = useOwnerMutation(api.checklist.dismiss);
  const [error, setError] = useState<string | null>(null);
  const run = (p: Promise<unknown>) => {
    setError(null);
    void p.catch((e) => setError(errorMessage(e)));
  };
  return (
    <div className="panel">
      {error && <p className="border-b px-3 py-2 text-sm text-bad">{error}</p>}
      <table className="checklist w-full border-collapse text-sm">
        <thead>
          <tr>
            <th scope="col" className="w-14">
              <span className="sr-only">Done</span>
            </th>
            <th scope="col">Task</th>
            <th scope="col" className="w-[30%]">
              Raises your chances for
            </th>
            <th scope="col" className="w-44">
              Do by
            </th>
            <th scope="col" className="w-12">
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row._id} className={cn(row.done && "bg-card/40")}>
              <td className="check">
                <input
                  type="checkbox"
                  checked={row.done}
                  aria-label={`${row.done ? "Not done" : "Done"}: ${row.task}`}
                  onChange={(e) => run(setDone({ id: row._id, done: e.target.checked }))}
                  className="size-5 cursor-pointer accent-[var(--good)]"
                />
              </td>
              <td className="task">
                <TaskCell row={row} />
              </td>
              <td data-label="Raises your chances for">
                <Helps row={row} />
              </td>
              <td data-label="Do by">
                <DoBy row={row} />
              </td>
              <td className="remove">
                <button
                  type="button"
                  aria-label={`Remove ${row.task}`}
                  title={row.source === "reviewer" ? "Remove; the reviewer won't suggest it again" : "Remove"}
                  onClick={() => run(dismiss({ id: row._id }))}
                  className="text-muted-foreground hover:text-bad"
                >
                  <X className="size-4" />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AddTask() {
  const choices = useOwnerQuery(api.checklist.choices, {});
  const add = useOwnerMutation(api.checklist.add);
  const [task, setTask] = useState("");
  const [kind, setKind] = useState<Kind>("other");
  const [helps, setHelps] = useState<string>("");
  const [doBy, setDoBy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await add({
        task,
        kind,
        helps: helps ? [helps as Id<"opportunities">] : [],
        doBy: parseDeadline(doBy || null),
      });
      setTask("");
      setHelps("");
      setDoBy("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-2">
      <div className="grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_9rem_14rem_10rem_auto] [&>*]:w-full [&>*]:min-w-0">
        <Input
          value={task}
          onChange={(e) => setTask(e.target.value)}
          placeholder="Add your own, e.g. Book the GRE"
          aria-label="Task"
          maxLength={200}
        />
        <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
        <select aria-label="Raises your chances for" value={helps} onChange={(e) => setHelps(e.target.value)}>
          <option value="">for no opportunity in particular</option>
          {(choices ?? []).map((o) => (
            <option key={o.id} value={o.id}>
              {o.title}
            </option>
          ))}
        </select>
        <Input type="date" aria-label="Do by" value={doBy} onChange={(e) => setDoBy(e.target.value)} />
        <Button type="submit" disabled={busy || !task.trim()}>
          Add
        </Button>
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
    </form>
  );
}

function ChecklistPage() {
  const list = useOwnerQuery(api.checklist.list, {});
  const refresh = useOwnerMutation(api.checklist.refresh);
  const [error, setError] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  if (list === undefined) return <Loading />;

  const ask = () => {
    setError(null);
    void refresh({}).catch((e) => setError(errorMessage(e)));
  };
  const button = (
    <Button size="sm" variant="outline" disabled={list.running || !list.hasOpportunities} onClick={ask}>
      {list.running ? "Reviewing…" : "Ask the reviewer"}
    </Button>
  );

  return (
    <div className="space-y-6">
      <Section title="Checklist" aside={button}>
        <div className="space-y-2">
          {list.summary ? (
            <p className="max-w-[70ch]">{list.summary}</p>
          ) : (
            <p className="max-w-[70ch] text-muted-foreground">
              The reviewer looks across every opportunity you're considering and lists what would raise the most chances
              at once: exams, certificates, programs, experience, and opportunities that lead to others.
            </p>
          )}
          <p className="meta">
            {list.running
              ? "reviewing your opportunities…"
              : list.checkedAt
                ? `last reviewed ${formatDate(list.checkedAt)} · updates every Monday`
                : "not reviewed yet · updates every Monday"}
            {" · "}
            {list.open.length} to do · {list.done.length} done
          </p>
          {(error ?? list.error) && (
            <p className="text-sm text-bad">Couldn't review: {error ?? list.error}. Ask again in a while.</p>
          )}
        </div>
      </Section>

      {list.open.length > 0 ? (
        <Rows rows={list.open} />
      ) : !list.hasOpportunities ? (
        <Empty>
          Nothing to plan around yet. Send the bot an opportunity, or save one for later, then ask the reviewer.
        </Empty>
      ) : (
        <Empty>
          {list.running ? "Working on it…" : "Nothing to do yet. Ask the reviewer to look across your list."}
        </Empty>
      )}

      <AddTask />

      {list.done.length > 0 && (
        <div className="space-y-3">
          <button
            type="button"
            aria-expanded={showDone}
            onClick={() => setShowDone((s) => !s)}
            className="meta underline decoration-dashed underline-offset-4 hover:text-foreground"
          >
            {showDone ? "hide" : "show"} done ({list.done.length})
          </button>
          {showDone && <Rows rows={list.done} />}
        </div>
      )}
    </div>
  );
}

export const Route = createFileRoute("/checklist")({
  component: ChecklistPage,
});
