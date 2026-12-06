import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Textarea } from "#/components/ui/textarea";
import { ListEditor } from "#/components/ListEditor";
import { Item, ItemList, Loading, Section } from "#/components/ui-bits";
import { Stories } from "#/components/Stories";
import { LinkedSources, Referees, WritingSamples } from "#/components/VaultExtras";

type Profile = Omit<Doc<"profile">, "_id" | "_creationTime">;
type DocKind = Doc<"documents">["kind"];

const DOC_KINDS: ReadonlyArray<DocKind> = [
  "cv",
  "transcript",
  "degree",
  "certificate",
  "coverLetter",
  "referenceLetter",
  "project",
  "paper",
  "nysc",
  "other",
];
const DOC_LABELS: Partial<Record<DocKind, string>> = {
  cv: "CV",
  coverLetter: "cover letter",
  referenceLetter: "reference letter",
  nysc: "NYSC",
};
const docLabel = (k: DocKind) => DOC_LABELS[k] ?? k;
const tracked = (k: DocKind) => k === "cv" || k === "coverLetter";

/**
 * A CV's track (frontend, research…), or the kind of opportunity a cover
 * letter is for; drafting picks the matching one.
 */
function TrackField({ kind, value, onChange }: { kind: DocKind; value: string; onChange: (v: string) => void }) {
  if (kind === "coverLetter")
    return (
      <select
        aria-label="Cover letter is for"
        className="h-9 rounded-sm border bg-background px-2 text-sm"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">for any kind</option>
        {OPPORTUNITY_KINDS.map((k) => (
          <option key={k} value={k}>
            for {k === "phd" ? "PhD" : k}
          </option>
        ))}
      </select>
    );
  return (
    <Input
      aria-label="CV track"
      placeholder="CV track"
      disabled={kind !== "cv"}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

const OPPORTUNITY_KINDS = [
  "job",
  "internship",
  "masters",
  "phd",
  "scholarship",
  "fellowship",
  "research",
  "grant",
  "conference",
  "other",
] as const;

const splitList = (value: string) =>
  value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="label-caps">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && <span className="meta">{hint}</span>}
    </label>
  );
}

function ListInput({
  value,
  onChange,
  placeholder,
}: {
  value: ReadonlyArray<string>;
  onChange: (v: Array<string>) => void;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState(value.join(", "));
  useEffect(() => {
    setDraft(value.join(", "));
  }, [value]);
  return (
    <Input
      value={draft}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => onChange(splitList(draft))}
    />
  );
}

function ProfileForm({ initial }: { initial: Profile }) {
  const save = useOwnerMutation(api.vault.saveProfile);
  const [p, setP] = useState<Profile>(initial);
  const [status, setStatus] = useState<string | null>(null);
  const set = <K extends keyof Profile>(key: K, value: Profile[K]) => setP((prev) => ({ ...prev, [key]: value }));
  const text = (
    key:
      | "fullName"
      | "headline"
      | "email"
      | "nationality"
      | "currentCountry"
      | "passportExpiry"
      | "nyscStatus"
      | "phone"
      | "dateOfBirth"
      | "passportNumber"
      | "address",
  ) => <Input value={p[key]} onChange={(e) => set(key, e.target.value)} />;

  async function onSave() {
    setStatus("saving…");
    try {
      await save({ profile: p });
      setStatus("saved");
    } catch (e) {
      setStatus(errorMessage(e));
    }
  }

  return (
    <div className="space-y-4">
      <Section title="About you">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name">{text("fullName")}</Field>
          <Field label="Headline">{text("headline")}</Field>
          <Field label="Email">{text("email")}</Field>
          <Field label="Nationality">{text("nationality")}</Field>
          <Field label="Lives in">{text("currentCountry")}</Field>
          <Field label="Passport valid until">{text("passportExpiry")}</Field>
          <Field label="NYSC">{text("nyscStatus")}</Field>
          <div className="sm:col-span-2">
            <Field label="Summary" hint="A short paragraph in your own words. The models read this first.">
              <Textarea rows={4} value={p.summary} onChange={(e) => set("summary", e.target.value)} />
            </Field>
          </div>
        </div>
      </Section>

      <Section title="Private — never sent to a model">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Phone">{text("phone")}</Field>
          <Field label="Date of birth">{text("dateOfBirth")}</Field>
          <Field label="Passport number">{text("passportNumber")}</Field>
          <Field label="Home address">{text("address")}</Field>
        </div>
      </Section>

      <Section title="Education">
        <ListEditor
          items={p.education}
          onChange={(v) => set("education", v)}
          addLabel="add education"
          empty={{
            institution: "",
            degree: "",
            field: "",
            classOfDegree: "",
            cgpa: null,
            cgpaScale: 5,
            startYear: null,
            endYear: null,
          }}
          fields={[
            { key: "institution", label: "Institution", wide: true },
            { key: "degree", label: "Degree" },
            { key: "field", label: "Field" },
            { key: "classOfDegree", label: "Class (e.g. First Class)" },
            { key: "cgpa", label: "CGPA", type: "number" },
            { key: "cgpaScale", label: "Out of", type: "number" },
            { key: "startYear", label: "Start year", type: "number" },
            { key: "endYear", label: "End year", type: "number" },
          ]}
        />
      </Section>

      <Section title="Tests">
        <ListEditor<Profile["tests"][number]>
          items={p.tests}
          onChange={(v) => set("tests", v)}
          addLabel="add test"
          empty={{ name: "IELTS", status: "planned", score: "", date: "", expiry: "" }}
          fields={[
            { key: "name", label: "Test" },
            { key: "status", label: "Status", options: ["taken", "planned", "none"] },
            { key: "score", label: "Score" },
            { key: "date", label: "Date" },
            { key: "expiry", label: "Expires" },
          ]}
        />
      </Section>

      <Section title="Experience">
        <ListEditor
          items={p.experience}
          onChange={(v) => set("experience", v)}
          addLabel="add experience"
          empty={{ organization: "", role: "", start: "", end: "", summary: "" }}
          fields={[
            { key: "role", label: "Role" },
            { key: "organization", label: "Organisation" },
            { key: "start", label: "Start" },
            { key: "end", label: "End (blank = present)" },
            { key: "summary", label: "What you did", type: "textarea" },
          ]}
        />
      </Section>

      <Section title="Skills, publications, awards">
        <div className="space-y-4">
          <Field label="Skills" hint="Comma separated">
            <ListInput value={p.skills} onChange={(v) => set("skills", v)} />
          </Field>
          <ListEditor
            items={p.publications}
            onChange={(v) => set("publications", v)}
            addLabel="add publication"
            empty={{ title: "", venue: "", year: null, url: "" }}
            fields={[
              { key: "title", label: "Title", wide: true },
              { key: "venue", label: "Venue" },
              { key: "year", label: "Year", type: "number" },
              { key: "url", label: "URL", wide: true },
            ]}
          />
          <ListEditor
            items={p.awards}
            onChange={(v) => set("awards", v)}
            addLabel="add award"
            empty={{ title: "", year: null, detail: "" }}
            fields={[
              { key: "title", label: "Award" },
              { key: "year", label: "Year", type: "number" },
              { key: "detail", label: "Detail", wide: true },
            ]}
          />
        </div>
      </Section>

      <Section title="What you're looking for">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Countries" hint="Comma separated">
            <ListInput
              value={p.preferences.countries}
              onChange={(v) => set("preferences", { ...p.preferences, countries: v })}
            />
          </Field>
          <Field label="Fields" hint="Comma separated">
            <ListInput
              value={p.preferences.fields}
              onChange={(v) => set("preferences", { ...p.preferences, fields: v })}
            />
          </Field>
          <Field label="Earliest start">
            <Input
              value={p.preferences.earliestStart}
              onChange={(e) => set("preferences", { ...p.preferences, earliestStart: e.target.value })}
            />
          </Field>
          <div className="flex flex-col gap-2 pt-5 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={p.preferences.fundedOnly}
                onChange={(e) => set("preferences", { ...p.preferences, fundedOnly: e.target.checked })}
              />
              Fully funded only
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={p.preferences.willingToRelocate}
                onChange={(e) => set("preferences", { ...p.preferences, willingToRelocate: e.target.checked })}
              />
              Willing to relocate
            </label>
          </div>
          <div className="sm:col-span-2">
            <span className="label-caps">Kinds</span>
            <div className="mt-1 flex flex-wrap gap-3 text-sm">
              {OPPORTUNITY_KINDS.map((kind) => (
                <label key={kind} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={p.preferences.kinds.includes(kind)}
                    onChange={(e) =>
                      set("preferences", {
                        ...p.preferences,
                        kinds: e.target.checked
                          ? [...p.preferences.kinds, kind]
                          : p.preferences.kinds.filter((k) => k !== kind),
                      })
                    }
                  />
                  {kind}
                </label>
              ))}
            </div>
          </div>
        </div>
      </Section>

      <Section title="Links">
        <div className="grid gap-3 sm:grid-cols-2">
          {(["portfolio", "blog", "github", "linkedin", "scholar"] as const).map((key) => (
            <Field key={key} label={key}>
              <Input value={p.links[key]} onChange={(e) => set("links", { ...p.links, [key]: e.target.value })} />
            </Field>
          ))}
        </div>
      </Section>

      <div className="sticky bottom-0 flex items-center justify-end gap-3 border-t bg-background py-3">
        {status && <span className="meta">{status}</span>}
        <Button onClick={() => void onSave()}>Save profile</Button>
      </div>
    </div>
  );
}

type DocumentFields = {
  _id: Id<"documents">;
  kind: DocKind;
  title: string;
  track: string | null;
  summary: string | null;
};

function DocumentForm({ doc, onDone }: { doc: DocumentFields; onDone: () => void }) {
  const update = useOwnerMutation(api.vault.updateDocument);
  const [kind, setKind] = useState<DocKind>(doc.kind);
  const [title, setTitle] = useState(doc.title);
  const [track, setTrack] = useState(doc.track ?? "");
  const [summary, setSummary] = useState(doc.summary ?? "");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="grid gap-2 sm:grid-cols-[8rem_1fr_8rem]"
      onSubmit={(e) => {
        e.preventDefault();
        void update({ id: doc._id, kind, title, track: tracked(kind) ? track : null, summary })
          .then(onDone)
          .catch((err) => setError(errorMessage(err)));
      }}
    >
      <select
        aria-label="Kind"
        className="h-9 rounded-sm border bg-background px-2 text-sm"
        value={kind}
        onChange={(e) => setKind(e.target.value as DocKind)}
      >
        {DOC_KINDS.map((k) => (
          <option key={k} value={k}>
            {docLabel(k)}
          </option>
        ))}
      </select>
      <Input aria-label="Title" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <TrackField kind={kind} value={track} onChange={setTrack} />
      <Textarea
        aria-label="Summary"
        className="sm:col-span-3"
        rows={3}
        placeholder="Summary: what this document shows (optional)"
        value={summary}
        onChange={(e) => setSummary(e.target.value)}
      />
      <div className="flex items-center gap-2 sm:col-span-3">
        <Button type="submit" size="sm">
          Save document
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        {error && <span className="meta text-bad">{error}</span>}
      </div>
    </form>
  );
}

function Documents() {
  const docs = useOwnerQuery(api.vault.listDocuments, {});
  const [editing, setEditing] = useState<Id<"documents"> | null>(null);
  const editingDoc = docs?.find((d) => d._id === editing);
  const generateUploadUrl = useOwnerMutation(api.vault.generateUploadUrl);
  const addDocument = useOwnerMutation(api.vault.addDocument);
  const removeDocument = useOwnerMutation(api.vault.removeDocument);
  const readAgain = useOwnerMutation(api.vault.readDocumentAgain);
  const [kind, setKind] = useState<DocKind>("cv");
  const [title, setTitle] = useState("");
  const [track, setTrack] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  async function upload(event: React.FormEvent) {
    event.preventDefault();
    if (!file) return;
    setStatus("uploading…");
    try {
      const url = await generateUploadUrl({});
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!response.ok) throw new Error("Upload failed");
      const { storageId } = (await response.json()) as { storageId: Id<"_storage"> };
      await addDocument({ storageId, kind, title, track: tracked(kind) ? track : null, fileName: file.name });
      setFile(null);
      setTitle("");
      setTrack("");
      setStatus("uploaded");
    } catch (e) {
      setStatus(errorMessage(e));
    }
  }

  return (
    <Section title="Documents">
      <form onSubmit={upload} className="mb-4 grid gap-2 sm:grid-cols-[8rem_1fr_8rem_auto]">
        <select
          className="h-9 rounded-sm border bg-background px-2 text-sm"
          value={kind}
          onChange={(e) => setKind(e.target.value as DocKind)}
        >
          {DOC_KINDS.map((k) => (
            <option key={k} value={k}>
              {docLabel(k)}
            </option>
          ))}
        </select>
        <Input placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <TrackField kind={kind} value={track} onChange={setTrack} />
        <div className="flex items-center gap-2">
          <label className="meta cursor-pointer whitespace-nowrap">
            <input type="file" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            {file ? file.name.slice(0, 18) : "choose file"}
          </label>
          <Button type="submit" size="sm" disabled={!file}>
            Upload
          </Button>
        </div>
      </form>
      {status && <p className="meta mb-2">{status}</p>}
      {editingDoc && (
        <div className="mb-4">
          <DocumentForm key={editingDoc._id} doc={editingDoc} onDone={() => setEditing(null)} />
        </div>
      )}
      {docs === undefined ? (
        <Loading />
      ) : (
        <ItemList>
          {docs.map((d) => (
            <Item
              key={d._id}
              label={docLabel(d.kind)}
              title={
                <a href={d.url ?? undefined} target="_blank" rel="noreferrer">
                  {d.title}
                </a>
              }
              meta={`${d.kind === "coverLetter" ? `for ${d.track ?? "any kind"} · ${d.read ? "ready for drafting" : "not read yet"} · ` : d.track ? `${d.track} · ` : ""}${Math.ceil(d.size / 1024)} KB`}
              actions={
                <>
                  {d.kind === "coverLetter" && !d.read && (
                    <button
                      type="button"
                      className="hover:text-foreground"
                      title="Read the letter again so drafting can use it"
                      onClick={() => void readAgain({ id: d._id })}
                    >
                      read again
                    </button>
                  )}
                  <button type="button" className="hover:text-foreground" onClick={() => setEditing(d._id)}>
                    edit
                  </button>
                  <button
                    type="button"
                    className="hover:text-bad"
                    onClick={() => {
                      if (editing === d._id) setEditing(null);
                      void removeDocument({ id: d._id });
                    }}
                  >
                    delete
                  </button>
                </>
              }
            >
              {d.summary && <p className="text-sm text-muted-foreground">{d.summary}</p>}
            </Item>
          ))}
        </ItemList>
      )}
    </Section>
  );
}

function ProfilePage() {
  const profile = useOwnerQuery(api.vault.getProfile, {});
  return (
    <div className="space-y-6">
      <Documents />
      <LinkedSources links={profile?.links} />
      <WritingSamples />
      <Stories />
      <Referees />
      {profile === undefined ? <Loading /> : <ProfileForm initial={profile} />}
    </div>
  );
}

export const Route = createFileRoute("/profile")({
  component: ProfilePage,
});
