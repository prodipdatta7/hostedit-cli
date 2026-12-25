/**
 * When an entry was turned on, and when it's meant to end.
 *
 * Both are kept in the line's comment, after the alias and before the note:
 *
 *   127.0.0.1 shop.test # @shop (since 2026-12-25 10:30Z, until 2026-12-26 10:30Z) The shop
 *
 * They're in UTC there, to the minute, and in local time on screen.
 */
import * as document from "./document.ts";
import { aliasOf, noteOf, timesOf, type Doc, type Line, type Times } from "./document.ts";
import { canonicalIp } from "./validate.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;

export const toMinute = (when: Date): Date => new Date(Math.floor(when.getTime() / MINUTE) * MINUTE);

export const withTimes = (line: Line, times: Times): Line => document.withLabel(line, aliasOf(line), noteOf(line), times);

/** Notes the time on every entry that `after` has in use and `before` didn't. */
export function stamp(before: Doc, after: Doc, now: Date): Doc {
  if (before === after) return after;
  const same = new Set(before.lines.map((l) => l.text));
  const changed = after.lines.filter((l) => l.kind === "entry" && !same.has(l.text));
  if (changed.length === 0) return after;
  const key = (l: Line, host: string): string => `${canonicalIp(l.ip)} ${host.toLowerCase()}`;
  const inUse = new Set(before.lines.flatMap((l) => (l.kind === "entry" ? l.hosts.map((h) => key(l, h)) : [])));
  const started = new Set(changed.filter((l) => !l.hosts.some((h) => inUse.has(key(l, h)))));
  if (started.size === 0) return after;
  const lines = after.lines.map((l) => {
    if (!started.has(l)) return l;
    const { until } = timesOf(l);
    // One that ran out earlier starts afresh, or it would be over right away.
    return withTimes(l, { since: now, until: until && until > now ? until : null });
  });
  return { ...after, lines };
}

const clock = (d: Date): string => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const midnight = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const date = (d: Date, now: Date): string => `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`}`;

/** Such as "today 10:30", "yesterday 18:05", "3 Dec 09:12" or "3 Dec 2025". */
export function sayWhen(d: Date, now: Date): string {
  const days = Math.round((midnight(now) - midnight(d)) / DAY);
  if (days === 0) return `today ${clock(d)}`;
  if (days === 1) return `yesterday ${clock(d)}`;
  if (days === -1) return `tomorrow ${clock(d)}`;
  return d.getFullYear() === now.getFullYear() ? `${date(d, now)} ${clock(d)}` : date(d, now);
}

/** Such as "in 5 minutes" or "in 3 days", and a date when it's far away. */
export function sayLeft(until: Date, now: Date): string {
  const left = until.getTime() - now.getTime();
  const of = (n: number, unit: string): string => `in ${n} ${unit}${n === 1 ? "" : "s"}`;
  if (left <= 0) return "expired";
  // Rounded down, so it never promises more time than there is.
  if (left < 60 * MINUTE) return of(Math.max(1, Math.floor(left / MINUTE)), "minute");
  if (left < 2 * DAY) return of(Math.floor(left / (60 * MINUTE)), "hour");
  if (left < 60 * DAY) return of(Math.floor(left / DAY), "day");
  return date(until, now);
}
