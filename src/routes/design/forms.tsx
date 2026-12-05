/**
 * Review page for the form looks in src/looks.css (branch design/form-variations).
 * Open /design/forms?look=<id> to preview one; "Use in the app" keeps it for
 * every page until cleared. Not linked from the nav.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Textarea } from "#/components/ui/textarea";
import { Section } from "#/components/ui-bits";

const LOOKS = [
  ["sunken", "Sunken wells"],
  ["pitch", "Pitch"],
  ["resend", "Resend"],
  ["underline", "Underline"],
  ["inverted", "Inverted fields"],
  ["dashed", "Dashed"],
  ["bevel", "Bevel"],
  ["terminal", "Terminal"],
  ["ghost", "Ghost pills"],
  ["cards", "Field cards"],
  ["paper", "Paper"],
  ["filled", "Filled rule"],
  ["contrast", "Contrast"],
  ["band", "Header band"],
  ["roomy", "Roomy"],
  ["band-a", "Header band A"],
  ["band-b", "Header band B"],
  ["band-c", "Header band C"],
  ["band-d", "Header band D"],
  ["band-e", "Header band E"],
  ["filled-a", "Filled rule A"],
  ["filled-b", "Filled rule B"],
  ["filled-c", "Filled rule C"],
  ["filled-d", "Filled rule D"],
  ["filled-e", "Filled rule E"],
  ["terminal-a", "Terminal A"],
  ["terminal-b", "Terminal B"],
  ["terminal-c", "Terminal C"],
  ["terminal-d", "Terminal D"],
  ["terminal-e", "Terminal E"],
  ["underline-a", "Underline A"],
  ["underline-b", "Underline B"],
  ["underline-c", "Underline C"],
  ["underline-d", "Underline D"],
  ["underline-e", "Underline E"],
  ["band-e1", "Side band × underline"],
  ["band-e2", "Side band × heavy rule"],
  ["band-e3", "Side band × lifted panel"],
  ["band-e2-light", "Side band × 2px rule"],
  ["band-e2-hair", "Side band × 1px rule"],
  ["band-e2-r2", "Side band × 2px rule, roomy"],
  ["band-e2-r1", "Side band × 1px rule, roomy"],
] as const;

const KEY = "opportunitist.look";
const selectClass = "h-9 w-full rounded-sm border bg-background px-2 text-sm";

function FormsPreview() {
  const [look, setLook] = useState<string>("");
  useEffect(() => setLook(document.documentElement.dataset.look ?? ""), []);

  function choose(next: string) {
    setLook(next);
    if (next) document.documentElement.dataset.look = next;
    else delete document.documentElement.dataset.look;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3" data-review-controls>
        <h1 className="text-xl font-semibold">Form looks</h1>
        <select className={selectClass + " max-w-48"} value={look} onChange={(e) => choose(e.target.value)}>
          <option value="">current</option>
          {LOOKS.map(([id, name], i) => (
            <option key={id} value={id}>
              {String(i + 1).padStart(2, "0")} {name}
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            try {
              if (look) localStorage.setItem(KEY, look);
              else localStorage.removeItem(KEY);
            } catch {
              // ignore: the choice just won't persist
            }
          }}
        >
          Use in the app
        </Button>
      </div>

      <Section title="Deadline reminders">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="label-caps">days before the deadline</span>
            <Input defaultValue="28, 14, 7, 3, 1, 0" />
            <span className="meta block">0 means the day itself. Late captures get only the nearest one.</span>
          </label>
          <label className="space-y-1">
            <span className="label-caps">time (Lagos)</span>
            <select className={selectClass} defaultValue={8}>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, "0")}:00
                </option>
              ))}
            </select>
          </label>
        </div>
      </Section>

      <Section title="Pages I read about you">
        <p className="meta mb-3">
          Portfolio and GitHub pages feed your profile. Blog posts also become writing samples, so drafts sound like
          you.
        </p>
        <div className="grid gap-2 sm:grid-cols-[1fr_8rem_auto]">
          <Input placeholder="https://…" />
          <select className="h-9 rounded-sm border bg-background px-2 text-sm" defaultValue="blog">
            <option>blog</option>
            <option>portfolio</option>
            <option>github</option>
          </select>
          <Button size="sm" disabled>
            Add
          </Button>
        </div>
      </Section>

      <div className="space-y-2">
        <Textarea rows={3} placeholder="Message…  (Ctrl+Enter to send)" />
        <div className="flex items-center justify-end gap-3">
          <Button variant="outline" size="sm">
            Send today's reminders now
          </Button>
          <Button size="sm">Send</Button>
        </div>
      </div>
    </div>
  );
}

export const Route = createFileRoute("/design/forms")({
  component: FormsPreview,
});
