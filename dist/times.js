/**
 * When an entry was turned on, and when it's meant to end.
 *
 * Both are kept in the line's comment, after the alias and before the note:
 *
 *   127.0.0.1 shop.test # @shop (since 2026-12-25 10:30Z, until 2026-12-26 10:30Z) The shop
 *
 * They're in UTC there, to the minute, and in local time on screen.
 */
import * as document from "./document.js";
import { aliasOf, noteOf, timesOf,                                 } from "./document.js";
import { CliError, EXIT } from "./errors.js";
import { canonicalIp } from "./validate.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;

export const toMinute = (when      )       => new Date(Math.floor(when.getTime() / MINUTE) * MINUTE);

export const withTimes = (line      , times       )       => document.withLabel(line, aliasOf(line), noteOf(line), times);

/** Notes the time on every entry that `after` has in use and `before` didn't. */
export function stamp(before     , after     , now      )      {
  if (before === after) return after;
  const same = new Set(before.lines.map((l) => l.text));
  const changed = after.lines.filter((l) => l.kind === "entry" && !same.has(l.text));
  if (changed.length === 0) return after;
  const key = (l      , host        )         => `${canonicalIp(l.ip)} ${host.toLowerCase()}`;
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

/** The end that "--for 2h" means. */
export function endAfter(value        , now      )       {
  const m = /^(\d{1,4})\s*(m|h|d|w)$/i.exec(value.trim());
  const amount = Number(m?.[1] ?? 0);
  if (!m || amount === 0) throw new CliError(`"${value}" isn't a length of time. Write it like 30m, 2h, 7d or 2w.`, EXIT.usage);
  const unit = { m: MINUTE, h: 60 * MINUTE, d: DAY, w: 7 * DAY }[m[2] .toLowerCase()                         ];
  return new Date(now.getTime() + amount * unit);
}

/** The end that "--until 2027-01-15" or "--until '2027-01-15 18:00'" means in local time, or null for "never". */
export function endAt(value        , now      )              {
  const text = value.trim();
  if (text.toLowerCase() === "never") return null;
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d)(?::\d\d(?:\.\d+)?)?(Z)?)?$/i.exec(text);
  const [y, mo, d, h, mi] = (m ?? []).slice(1, 6).map((n) => (n === undefined ? undefined : Number(n)));
  const end = !m ? null : m[6] ? new Date(Date.UTC(y , mo  - 1, d, h, mi)) : h === undefined ? new Date(y , mo  - 1, d  + 1) : new Date(y , mo  - 1, d, h, mi);
  // 31 February would quietly become 3 March.
  const day = end && (m [6] ? end.getUTCDate() : h === undefined ? new Date(y , mo  - 1, d).getDate() : end.getDate());
  if (!end || day !== d || (h ?? 0) > 23 || (mi ?? 0) > 59 || mo  > 12) throw new CliError(`"${value}" isn't a time. Write it like 2027-01-15, "2027-01-15 18:00" or never.`, EXIT.usage);
  if (end <= now) throw new CliError(`${text} has passed already.`, EXIT.usage);
  return end;
}

const clock = (d      )         => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const midnight = (d      )         => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const date = (d      , now      )         => `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`}`;

/** Such as "today 10:30", "yesterday 18:05", "3 Dec 09:12" or "3 Dec 2025". */
export function sayWhen(d      , now      )         {
  const days = Math.round((midnight(now) - midnight(d)) / DAY);
  if (days === 0) return `today ${clock(d)}`;
  if (days === 1) return `yesterday ${clock(d)}`;
  if (days === -1) return `tomorrow ${clock(d)}`;
  return d.getFullYear() === now.getFullYear() ? `${date(d, now)} ${clock(d)}` : date(d, now);
}

/** Such as "in 5 minutes" or "in 3 days", and a date when it's far away. */
export function sayLeft(until      , now      )         {
  const left = until.getTime() - now.getTime();
  const of = (n        , unit        )         => `in ${n} ${unit}${n === 1 ? "" : "s"}`;
  if (left <= 0) return "expired";
  // Rounded down, so it never promises more time than there is.
  if (left < 60 * MINUTE) return of(Math.max(1, Math.floor(left / MINUTE)), "minute");
  if (left < 2 * DAY) return of(Math.floor(left / (60 * MINUTE)), "hour");
  if (left < 60 * DAY) return of(Math.floor(left / DAY), "day");
  return date(until, now);
}
