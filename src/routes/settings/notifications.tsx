import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { errorMessage, useOwnerAction, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Loading, Section } from "#/components/ui-bits";
import { SettingsNav } from "#/components/SettingsNav";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Lagos is UTC+1 all year. */
const LAGOS_OFFSET_HOURS = 1;

type Settings = {
  reminderOffsets: Array<number>;
  reminderHourUtc: number;
  digestWeekday: number;
  followUpDays: number;
};

function parseOffsets(text: string): Array<number> {
  return text
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 0);
}

function NotificationsForm({ initial }: { initial: Settings }) {
  const save = useOwnerMutation(api.reminders.saveSettings);
  const sendNow = useOwnerAction(api.remindersWorker.sendNow);
  const [offsets, setOffsets] = useState(initial.reminderOffsets.join(", "));
  const [hourLagos, setHourLagos] = useState((initial.reminderHourUtc + LAGOS_OFFSET_HOURS) % 24);
  const [weekday, setWeekday] = useState(initial.digestWeekday);
  const [followUpDays, setFollowUpDays] = useState(initial.followUpDays);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    setOffsets(initial.reminderOffsets.join(", "));
  }, [initial.reminderOffsets]);

  async function onSave() {
    setStatus("saving…");
    try {
      await save({
        reminderOffsets: parseOffsets(offsets),
        reminderHourUtc: (hourLagos - LAGOS_OFFSET_HOURS + 24) % 24,
        digestWeekday: weekday,
        followUpDays,
      });
      setStatus("saved");
    } catch (e) {
      setStatus(errorMessage(e));
    }
  }

  async function onSendNow() {
    setStatus("sending…");
    try {
      const { attempted, sent } = await sendNow({});
      setStatus(
        attempted === 0
          ? "nothing to send today"
          : sent === attempted
            ? `sent ${sent} message${sent === 1 ? "" : "s"} to Telegram`
            : `sent ${sent} of ${attempted}; check the bot token and chat id`,
      );
    } catch (e) {
      setStatus(errorMessage(e));
    }
  }

  return (
    <div className="space-y-4">
      <Section title="Deadline reminders">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="label-caps">days before the deadline</span>
            <Input value={offsets} onChange={(e) => setOffsets(e.target.value)} />
            <span className="meta block">0 means the day itself. Late captures get only the nearest one.</span>
          </label>
          <label className="space-y-1">
            <span className="label-caps">time (Lagos)</span>
            <select
              className="h-9 w-full rounded-sm border bg-background px-2 text-sm"
              value={hourLagos}
              onChange={(e) => setHourLagos(Number(e.target.value))}
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, "0")}:00
                </option>
              ))}
            </select>
          </label>
        </div>
      </Section>
      <Section title="Weekly digest and follow-ups">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="label-caps">digest day</span>
            <select
              className="h-9 w-full rounded-sm border bg-background px-2 text-sm"
              value={weekday}
              onChange={(e) => setWeekday(Number(e.target.value))}
            >
              {WEEKDAYS.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="label-caps">follow-up after applying (days)</span>
            <Input
              type="number"
              min={1}
              max={90}
              value={followUpDays}
              onChange={(e) => setFollowUpDays(Number(e.target.value))}
            />
          </label>
        </div>
      </Section>
      <div className="flex flex-wrap items-center justify-end gap-3">
        {status && <span className="meta">{status}</span>}
        <Button variant="outline" onClick={() => void onSendNow()}>
          Send today's reminders now
        </Button>
        <Button onClick={() => void onSave()}>Save</Button>
      </div>
    </div>
  );
}

function NotificationsPage() {
  const settings = useOwnerQuery(api.reminders.getSettings, {});
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Settings</h1>
      <SettingsNav />
      {settings === undefined ? <Loading /> : <NotificationsForm initial={settings} />}
    </div>
  );
}

export const Route = createFileRoute("/settings/notifications")({
  component: NotificationsPage,
});
