/**
 * Profile page sections beyond the main form: referees, linked pages the
 * assistant reads (portfolio, blog…), and writing samples for drafting.
 */
import { useState } from "react";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Textarea } from "#/components/ui/textarea";
import { Loading, Section } from "#/components/ui-bits";

type Referee = Omit<Doc<"referees">, "_id" | "_creationTime">;
type SourceKind = Doc<"linkedSources">["kind"];
type Links = Doc<"profile">["links"];

const EMPTY_REFEREE: Referee = {
  name: "",
  title: "",
  organization: "",
  relationship: "",
  email: "",
  phone: "",
  notes: "",
};

const REFEREE_FIELDS: ReadonlyArray<[keyof Referee, string]> = [
  ["title", "Title (Prof., Dr.)"],
  ["name", "Name"],
  ["organization", "Organisation"],
  ["relationship", "Relationship (e.g. project supervisor)"],
  ["email", "Email (private)"],
  ["phone", "Phone (private)"],
];

function RefereeForm({ initial, id, onDone }: { initial: Referee; id: Id<"referees"> | null; onDone: () => void }) {
  const save = useOwnerMutation(api.vault.saveReferee);
  const [referee, setReferee] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="grid gap-2 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save({ id, referee })
          .then(onDone)
          .catch((err) => setError(errorMessage(err)));
      }}
    >
      {REFEREE_FIELDS.map(([key, label]) => (
        <Input
          key={key}
          placeholder={label}
          value={referee[key]}
          onChange={(e) => setReferee({ ...referee, [key]: e.target.value })}
        />
      ))}
      <div className="flex items-center gap-2 sm:col-span-2">
        <Button type="submit" size="sm">
          Save referee
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        {error && <span className="meta text-bad">{error}</span>}
      </div>
    </form>
  );
}

export function Referees() {
  const referees = useOwnerQuery(api.vault.listReferees, {});
  const remove = useOwnerMutation(api.vault.removeReferee);
  const [editing, setEditing] = useState<Id<"referees"> | "new" | null>(null);
  const editingReferee = referees?.find((r) => r._id === editing);

  return (
    <Section
      title="Referees"
      aside={
        editing === null && (
          <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
            Add referee
          </Button>
        )
      }
    >
      <p className="meta mb-3">Contact details stay private: drafts use placeholders that are filled in at the end.</p>
      {editing !== null && (
        <div className="mb-4">
          <RefereeForm
            key={editing}
            id={editing === "new" ? null : editing}
            initial={editingReferee ? (({ _id, _creationTime, ...rest }) => rest)(editingReferee) : EMPTY_REFEREE}
            onDone={() => setEditing(null)}
          />
        </div>
      )}
      {referees === undefined ? (
        <Loading />
      ) : referees.length === 0 ? (
        <p className="text-sm text-muted-foreground">No referees yet.</p>
      ) : (
        <ul className="divide-y">
          {referees.map((r, i) => (
            <li key={r._id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="min-w-0">
                <p>
                  {[r.title, r.name].filter(Boolean).join(" ")} <span className="meta">referee_{i + 1}</span>
                </p>
                <p className="meta">{[r.relationship, r.organization].filter(Boolean).join(" · ")}</p>
              </div>
              <div className="flex shrink-0 gap-3 whitespace-nowrap">
                <button type="button" className="meta hover:text-foreground" onClick={() => setEditing(r._id)}>
                  edit
                </button>
                <button type="button" className="meta hover:text-bad" onClick={() => void remove({ id: r._id })}>
                  delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

const SOURCE_KINDS: ReadonlyArray<SourceKind> = ["portfolio", "blog", "github", "linkedin", "scholar", "other"];

export function LinkedSources({ links }: { links: Links | undefined }) {
  const sources = useOwnerQuery(api.vault.listSources, {});
  const add = useOwnerMutation(api.vault.addSource);
  const remove = useOwnerMutation(api.vault.removeSource);
  const [url, setUrl] = useState("");
  const [kind, setKind] = useState<SourceKind>("blog");
  const [error, setError] = useState<string | null>(null);

  const fromProfile = links
    ? (Object.entries(links) as Array<[SourceKind, string]>).filter(([, value]) => value.trim())
    : [];

  const submit = (u: string, k: SourceKind) =>
    add({ url: u, kind: k })
      .then(() => setError(null))
      .catch((e) => setError(errorMessage(e)));

  return (
    <Section
      title="Pages I read about you"
      aside={
        fromProfile.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void Promise.all(fromProfile.map(([k, u]) => submit(u, k)))}
          >
            Read my profile links
          </Button>
        )
      }
    >
      <p className="meta mb-3">
        Portfolio and GitHub pages feed your profile. Blog posts also become writing samples, so drafts sound like you.
      </p>
      <form
        className="mb-3 grid gap-2 sm:grid-cols-[1fr_8rem_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(url, kind).then(() => setUrl(""));
        }}
      >
        <Input placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
        <select
          className="h-9 rounded-sm border bg-background px-2 text-sm"
          value={kind}
          onChange={(e) => setKind(e.target.value as SourceKind)}
        >
          {SOURCE_KINDS.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
        <Button type="submit" size="sm" disabled={!url.trim()}>
          Add
        </Button>
      </form>
      {error && <p className="meta mb-2 text-bad">{error}</p>}
      {sources === undefined ? (
        <Loading />
      ) : (
        <ul className="divide-y">
          {sources.map((s) => (
            <li key={s._id} className="flex items-start justify-between gap-3 py-2 text-sm">
              <div className="min-w-0">
                <a href={s.url} target="_blank" rel="noreferrer" className="block truncate">
                  {s.url}
                </a>
                <p className={`meta ${s.status === "failed" ? "text-bad" : ""}`}>
                  {s.kind} · {s.status === "pending" ? "reading…" : s.status === "failed" ? s.error : "read"}
                </p>
                {s.summary && <p className="mt-1 text-muted-foreground">{s.summary}</p>}
              </div>
              <div className="flex shrink-0 gap-3">
                <button type="button" className="meta hover:text-foreground" onClick={() => void submit(s.url, s.kind)}>
                  re-read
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
  );
}

export function WritingSamples() {
  const samples = useOwnerQuery(api.vault.listSamples, {});
  const add = useOwnerMutation(api.vault.addSample);
  const remove = useOwnerMutation(api.vault.removeSample);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  return (
    <Section title="Writing samples">
      <p className="meta mb-3">
        Paste things you wrote yourself (an old cover letter, an essay). Drafts copy your voice.
      </p>
      <form
        className="mb-3 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void add({ title, text })
            .then(() => {
              setTitle("");
              setText("");
              setError(null);
            })
            .catch((err) => setError(errorMessage(err)));
        }}
      >
        <Input placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <Textarea rows={5} placeholder="Your own writing…" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={!text.trim()}>
            Add sample
          </Button>
          {error && <span className="meta text-bad">{error}</span>}
        </div>
      </form>
      {samples === undefined ? (
        <Loading />
      ) : (
        <ul className="divide-y">
          {samples.map((s) => (
            <li key={s._id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="min-w-0">
                <p className="truncate">{s.title}</p>
                <p className="meta">
                  {s.url ? "from a linked page" : "pasted"} · {s.text.split(/\s+/).length} words
                </p>
              </div>
              <button type="button" className="meta hover:text-bad" onClick={() => void remove({ id: s._id })}>
                delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
