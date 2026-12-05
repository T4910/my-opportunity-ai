import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Textarea } from "#/components/ui/textarea";
import { ListEditor } from "#/components/ListEditor";
import { Loading, Section } from "#/components/ui-bits";
import { Stories } from "#/components/Stories";
import { LinkedSources, Referees, WritingSamples } from "#/components/VaultExtras";

type Profile = Omit<Doc<"profile">, "_id" | "_creationTime">;
type DocKind = Doc<"documents">["kind"];

const DOC_KINDS: ReadonlyArray<DocKind> = [
  "cv",
  "transcript",
  "degree",
  "certificate",
  "referenceLetter",
  "project",
  "paper",
  "nysc",
  "other",
];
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

function Documents() {
  const docs = useOwnerQuery(api.vault.listDocuments, {});
  const generateUploadUrl = useOwnerMutation(api.vault.generateUploadUrl);
  const addDocument = useOwnerMutation(api.vault.addDocument);
  const removeDocument = useOwnerMutation(api.vault.removeDocument);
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
      await addDocument({ storageId, kind, title, track: kind === "cv" ? track : null, fileName: file.name });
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
              {k}
            </option>
          ))}
        </select>
        <Input placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <Input
          placeholder="CV track"
          disabled={kind !== "cv"}
          value={track}
          onChange={(e) => setTrack(e.target.value)}
        />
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
      {docs === undefined ? (
        <Loading />
      ) : (
        <ul className="divide-y">
          {docs.map((d) => (
            <li key={d._id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="min-w-0">
                <a href={d.url ?? undefined} target="_blank" rel="noreferrer" className="truncate">
                  {d.title}
                </a>
                <p className="meta">
                  {d.kind}
                  {d.track ? ` · ${d.track}` : ""} · {Math.ceil(d.size / 1024)} KB
                </p>
              </div>
              <button type="button" className="meta hover:text-bad" onClick={() => void removeDocument({ id: d._id })}>
                delete
              </button>
            </li>
          ))}
        </ul>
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
