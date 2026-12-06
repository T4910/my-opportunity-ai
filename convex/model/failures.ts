/**
 * When failed work is tried again. Pure.
 *
 * Failed work (research, an intake run, a preparation, reading a linked
 * source, a review) is retried on a widening schedule. When every provider it tried is
 * cooling down (a rate limit or a used-up daily quota), the next try waits
 * until the first of them is available again, since trying earlier would fail
 * the same way.
 */

export type FailureTask = "research" | "intake" | "prepare" | "readSource" | "review";
export type FailureStatus = "waiting" | "retrying" | "resolved" | "gaveUp" | "dismissed";
export type Attempt = { key: string; outcome: string };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Waits after the 1st, 2nd… failed try. */
export const RETRY_DELAYS_MS: ReadonlyArray<number> = [10 * MINUTE, 30 * MINUTE, 2 * HOUR, 6 * HOUR, 24 * HOUR];
/** Automatic tries before giving up; a manual retry is still possible after that. */
export const MAX_TRIES = RETRY_DELAYS_MS.length + 1;
/** Retries started per cron tick, so a backlog doesn't hit the providers all at once. */
export const RETRIES_PER_TICK = 3;
/** A retry still "retrying" after this has a dead worker. */
export const STALE_RETRY_MS = 20 * MINUTE;

export const OPEN_STATUSES: ReadonlyArray<FailureStatus> = ["waiting", "retrying", "gaveUp"];

/** The keys a chain actually tried or skipped for cooling (not the unconfigured ones). */
export function triedKeys(attempts: ReadonlyArray<Attempt>): Array<string> {
  return attempts.filter((a) => a.outcome !== "not configured").map((a) => a.key);
}

/**
 * When to try again after `tries` failed tries, or null to give up.
 * `cooldownEnds` holds the cooldown expiries when every provider tried is
 * cooling down, else null.
 */
export function nextRetryAt(input: {
  now: number;
  tries: number;
  cooldownEnds: ReadonlyArray<number> | null;
}): number | null {
  if (input.tries >= MAX_TRIES) return null;
  const delay = RETRY_DELAYS_MS[Math.min(Math.max(input.tries, 1), RETRY_DELAYS_MS.length) - 1]!;
  const backoff = input.now + delay;
  if (!input.cooldownEnds?.length) return backoff;
  return Math.max(backoff, Math.min(...input.cooldownEnds) + MINUTE);
}

export const TASK_LABELS: Record<FailureTask, string> = {
  research: "Research",
  intake: "Reading a message",
  prepare: "Preparing an application",
  readSource: "Reading a linked page",
  review: "Reviewing",
};
