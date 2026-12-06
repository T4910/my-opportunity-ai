/** Small presentational pieces shared by the pages. */
import type { ReactNode } from "react";
import { STATUS_LABELS } from "../../convex/model/review";
import { cn } from "#/lib/utils";

const DAY = 86_400_000;

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Lagos",
  });
}

export function daysLeft(deadline: number, now = Date.now()): number {
  const lagos = (ms: number) => Math.floor((ms + 3_600_000) / DAY);
  return lagos(deadline) - lagos(now);
}

export function Deadline({ deadline, verified, text }: { deadline: number | null; verified: boolean; text?: string }) {
  if (deadline === null) {
    return <span className="meta">{text ? `“${text}” ⚠` : "no deadline ⚠"}</span>;
  }
  const days = daysLeft(deadline);
  const urgent = days >= 0 && days <= 3;
  const label = days < 0 ? "closed" : days === 0 ? "today" : `${days}d`;
  return (
    <span
      className={cn("meta whitespace-nowrap", urgent && "text-bad")}
      title={verified ? "Read on an official page" : "Not confirmed on an official page"}
    >
      {formatDate(deadline)} · {label}
      {verified ? "" : " ⚠"}
    </span>
  );
}

const VERDICT_CLASS: Record<string, string> = {
  strong: "text-good",
  possible: "text-foreground",
  unlikely: "text-warn",
  ineligible: "text-bad",
};

export function Score({ score, verdict }: { score: number | null; verdict: string | null }) {
  if (score === null) return <span className="meta whitespace-nowrap">unscored</span>;
  return (
    <span className={cn("font-mono text-sm whitespace-nowrap tabular-nums", verdict ? VERDICT_CLASS[verdict] : "")}>
      {String(score).padStart(2, " ")}/100{verdict ? ` ${verdict}` : ""}
    </span>
  );
}

export function StatusTag({ status }: { status: string }) {
  return (
    <span className="rounded-sm border px-1.5 py-0.5 whitespace-nowrap font-mono text-[0.7rem] uppercase tracking-wider">
      {STATUS_LABELS[status as keyof typeof STATUS_LABELS] ?? status}
    </span>
  );
}

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="panel section">
      <div className="section-band">
        <h2 className="label-caps">{title}</h2>
        {aside && <div className="section-actions">{aside}</div>}
      </div>
      <div className="section-body">{children}</div>
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>;
}

export function Loading() {
  return <p className="meta py-6 text-center">loading…</p>;
}

/**
 * A list of records inside a section (documents, sources, referees…). Each
 * item has a small-caps label (its kind), a title, optional actions, a mono
 * meta line and an optional body; sections.css lays them out.
 */
export function ItemList({ children, ordered }: { children: ReactNode; ordered?: boolean }) {
  const Tag = ordered ? "ol" : "ul";
  return <Tag className="items">{children}</Tag>;
}

export function Item({
  label,
  title,
  meta,
  actions,
  children,
  muted,
}: {
  label?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  muted?: boolean;
}) {
  return (
    <li className={cn("item", muted && "item-muted")}>
      <div className="item-head">
        <div className="item-heading">
          {label !== undefined && <span className="item-label">{label}</span>}
          <div className="item-title">{title}</div>
        </div>
        {actions && <div className="item-actions">{actions}</div>}
      </div>
      {meta && <div className="item-meta">{meta}</div>}
      {children && <div className="item-body">{children}</div>}
    </li>
  );
}
