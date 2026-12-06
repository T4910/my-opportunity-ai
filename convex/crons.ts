import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Hourly so the reminder hour can be changed in settings; the job itself
// runs only at the configured hour, once per Lagos day.
crons.hourly("reminders", { minuteUTC: 0 }, internal.remindersWorker.tick, {});

// 05:00 UTC, so new finds are researched before the 07:00 reminders.
crons.daily("discovery", { hourUTC: 5, minuteUTC: 0 }, internal.discoveryWorker.run, {});

// Closes runs and chat replies whose worker died, so nothing stays "busy" forever.
crons.interval("close stale runs", { minutes: 5 }, internal.runs.closeStale, {});
crons.interval("close stale replies", { minutes: 5 }, internal.chat.closeStaleReplies, {});

// Retries failed research, intake, preparation and linked pages when they are due (failures.ts).
crons.interval("retry failures", { minutes: 10 }, internal.failures.retryDue, {});

// 06:00 UTC: reviews up to three opportunities saved for later or being prepared
// (what to do to get ready, next cycle's deadline, costs); see reviews.ts.
crons.daily("review saved opportunities", { hourUTC: 6, minuteUTC: 0 }, internal.reviews.sweep, {});

// Mondays 06:30 UTC, after the reviews: the checklist across all opportunities (checklist.ts).
crons.weekly("checklist", { dayOfWeek: "monday", hourUTC: 6, minuteUTC: 30 }, internal.checklist.sweep, {});

crons.daily("prune error log", { hourUTC: 3, minuteUTC: 30 }, internal.failures.prune, {});
crons.daily("prune sessions", { hourUTC: 3, minuteUTC: 15 }, internal.auth.pruneExpired, {});
crons.daily("prune telegram updates", { hourUTC: 3, minuteUTC: 20 }, internal.telegram.pruneUpdates, { keep: 500 });
crons.weekly("prune reminder log", { dayOfWeek: "sunday", hourUTC: 3, minuteUTC: 25 }, internal.reminders.pruneLog, {});

export default crons;
