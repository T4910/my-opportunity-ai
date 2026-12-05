import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Hourly so the reminder hour can be changed in settings; the job itself
// runs only at the configured hour, once per Lagos day.
crons.hourly("reminders", { minuteUTC: 0 }, internal.remindersWorker.tick, {});

crons.daily("prune sessions", { hourUTC: 3, minuteUTC: 15 }, internal.auth.pruneExpired, {});
crons.daily("prune telegram updates", { hourUTC: 3, minuteUTC: 20 }, internal.telegram.pruneUpdates, { keep: 500 });
crons.weekly("prune reminder log", { dayOfWeek: "sunday", hourUTC: 3, minuteUTC: 25 }, internal.reminders.pruneLog, {});

export default crons;
