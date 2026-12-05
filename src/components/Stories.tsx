/**
 * The story bank: STAR stories that answer common interview and essay
 * questions ("a time you did something hard"). The chat and drafts use them.
 */
import { useState } from "react";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { errorMessage, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Textarea } from "#/components/ui/textarea";
import { Loading, Section } from "#/components/ui-bits";

type Story = Omit<Doc<"stories">, "_id" | "_creationTime">;

const EMPTY: Story = { title: "", prompt: "", situation: "", task: "", action: "", result: "", tags: [] };

/** Common prompts worth having a story for. */
export const COMMON_PROMPTS = [
  "Tell me about a time you did something hard.",
  "Describe a failure and what you learned.",
  "A time you led without authority.",
  "A conflict in a team and how you handled it.",
  "Your proudest project.",
  "Why this field, and why now?",
];

const STAR: ReadonlyArray<[keyof Pick<Story, "situation" | "task" | "action" | "result">, string]> = [
  ["situation", "Situation"],
  ["task", "Task"],
  ["action", "Action (what you did)"],
  ["result", "Result (numbers if you have them)"],
];

function StoryForm({ id, initial, onDone }: { id: Id<"stories"> | null; initial: Story; onDone: () => void }) {
  const save = useOwnerMutation(api.vault.saveStory);
  const [story, setStory] = useState(initial);
  const [tags, setTags] = useState(initial.tags.join(", "));
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save({ id, story: { ...story, tags: tags.split(",") } })
          .then(onDone)
          .catch((err) => setError(errorMessage(err)));
      }}
    >
      <Input placeholder="Title" value={story.title} onChange={(e) => setStory({ ...story, title: e.target.value })} />
      <Input
        placeholder="Question it answers"
        list="story-prompts"
        value={story.prompt}
        onChange={(e) => setStory({ ...story, prompt: e.target.value })}
      />
      <datalist id="story-prompts">
        {COMMON_PROMPTS.map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>
      {STAR.map(([key, label]) => (
        <Textarea
          key={key}
          rows={2}
          placeholder={label}
          value={story[key]}
          onChange={(e) => setStory({ ...story, [key]: e.target.value })}
        />
      ))}
      <Input placeholder="Tags, comma separated" value={tags} onChange={(e) => setTags(e.target.value)} />
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm">
          Save story
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        {error && <span className="meta text-bad">{error}</span>}
      </div>
    </form>
  );
}

export function Stories() {
  const stories = useOwnerQuery(api.vault.listStories, {});
  const remove = useOwnerMutation(api.vault.removeStory);
  const [editing, setEditing] = useState<Id<"stories"> | "new" | null>(null);
  const current = stories?.find((s) => s._id === editing);
  const missing = stories ? COMMON_PROMPTS.filter((p) => !stories.some((s) => s.prompt === p)) : [];

  return (
    <Section
      title="Story bank"
      aside={
        editing === null && (
          <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
            Add story
          </Button>
        )
      }
    >
      {editing !== null && (
        <div className="mb-4">
          <StoryForm
            key={editing}
            id={editing === "new" ? null : editing}
            initial={current ? (({ _id, _creationTime, ...rest }) => rest)(current) : EMPTY}
            onDone={() => setEditing(null)}
          />
        </div>
      )}
      {stories === undefined ? (
        <Loading />
      ) : (
        <>
          <ul className="divide-y">
            {stories.map((s) => (
              <li key={s._id} className="flex items-start justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <p>{s.title}</p>
                  <p className="meta">{[s.prompt, ...s.tags].filter(Boolean).join(" · ")}</p>
                </div>
                <div className="flex shrink-0 gap-3">
                  <button type="button" className="meta hover:text-foreground" onClick={() => setEditing(s._id)}>
                    edit
                  </button>
                  <button type="button" className="meta hover:text-bad" onClick={() => void remove({ id: s._id })}>
                    delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {missing.length > 0 && (
            <p className="meta mt-3">
              No story yet for: {missing.slice(0, 3).join(" / ")}
              {missing.length > 3 ? " …" : ""}
            </p>
          )}
        </>
      )}
    </Section>
  );
}
