/**
 * Profiles: named groups of entries that are switched on and off together.
 *
 * Each one is a block in the hosts file between two comment lines, so other
 * programs read the file as usual and backups cover profiles too:
 *
 *   # hostedit:profile staging
 *   10.0.0.5 api.test
 *   # hostedit:end
 *
 * A profile that is off has its entries commented out.
 */
import { isIP } from "node:net";
import * as document from "./document.ts";
import { makeLine, type Doc, type Issue, type Line, type Selector } from "./document.ts";
import { CliError, EXIT } from "./errors.ts";
import { closest } from "./suggest.ts";
import { sameIp } from "./validate.ts";

const START = /^[ \t]*#[ \t]*hostedit:profile\b[ \t]*(.*?)[ \t]*$/i;
const END = /^[ \t]*#[ \t]*hostedit:end[ \t]*$/i;
const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** What --profile takes to mean the entries that are in no profile. */
export const NONE = "none";

/** `start` and `end` are the positions of the two marker lines. */
export type Profile = { name: string; start: number; end: number; on: boolean; entries: number };

export function requireProfile(value: string): string {
  const name = value.toLowerCase();
  if (!NAME.test(name)) throw new CliError(`"${value}" can't be a profile name. Use letters, digits, - and _, up to 40 of them.`, EXIT.usage);
  if (name === NONE) throw new CliError(`"${NONE}" means no profile, so a profile can't be called that.`, EXIT.usage);
  return name;
}

const isEntry = (l: Line): boolean => l.kind === "entry" || l.kind === "disabled";
const has = (l: Line, host: string): boolean => isEntry(l) && l.hosts.some((h) => h.toLowerCase() === host.toLowerCase());
const matches = (l: Line, s: Selector): boolean => has(l, s.host) && (s.ip === undefined || sameIp(l.ip, s.ip));

/** The profiles that are whole, and what is wrong with the rest. */
export function scan(doc: Doc): { profiles: Profile[]; issues: Issue[] } {
  const profiles: Profile[] = [];
  const issues: Issue[] = [];
  let open: { name: string; start: number; good: boolean } | null = null;
  doc.lines.forEach((l, i) => {
    if (l.kind !== "other" || !l.text.includes(":")) return;
    const start = START.exec(l.text);
    if (start) {
      if (open) issues.push({ line: open.start + 1, message: `profile "${open.name}" has no "# hostedit:end" before the next one starts` });
      const name = document.printable(start[1]!).toLowerCase();
      const valid = NAME.test(name) && name !== NONE;
      const repeated = profiles.some((p) => p.name === name);
      if (!valid) issues.push({ line: i + 1, message: `"${name}" isn't a valid profile name` });
      else if (repeated) issues.push({ line: i + 1, message: `there is already a profile "${name}" above` });
      open = { name, start: i, good: valid && !repeated };
    } else if (END.test(l.text)) {
      if (!open) issues.push({ line: i + 1, message: '"# hostedit:end" without a profile before it' });
      else if (open.good) {
        const inside = doc.lines.slice(open.start + 1, i);
        profiles.push({ name: open.name, start: open.start, end: i, on: inside.some((e) => e.kind === "entry"), entries: inside.filter(isEntry).length });
      }
      open = null;
    }
  });
  const left = open as { name: string; start: number } | null;
  if (left) issues.push({ line: left.start + 1, message: `profile "${left.name}" has no "# hostedit:end"` });
  return { profiles, issues };
}

/** All profiles, for changes that would be unsafe if one of them is damaged. */
function whole(doc: Doc): Profile[] {
  const { profiles, issues } = scan(doc);
  if (issues[0]) throw new CliError(`Profiles can't be changed until this is fixed. Line ${issues[0].line}: ${issues[0].message}.`);
  return profiles;
}

export function find(doc: Doc, name: string): Profile {
  const all = whole(doc);
  const found = all.find((p) => p.name === name);
  if (found) return found;
  const guess = closest(name, all.map((p) => p.name));
  const hint = all.length > 0 ? ` There is: ${all.map((p) => p.name).join(", ")}.` : " There are none yet.";
  throw new CliError(`There is no profile "${name}".${hint}`, EXIT.failed, { tries: guess ? [{ swap: [name, guess] }] : [] });
}

/** The profile each line is in. */
export function owners(doc: Doc, profiles: readonly Profile[] = scan(doc).profiles): (Profile | null)[] {
  const owner: (Profile | null)[] = doc.lines.map(() => null);
  for (const p of profiles) for (let i = p.start + 1; i < p.end; i++) owner[i] = p;
  return owner;
}

export const turnOn = (l: Line): Line => makeLine(l.text.replace(/^[ \t]*# ?/, ""), l.eol);
export function turnOff(l: Line): Line {
  const off = makeLine(`# ${l.text}`, l.eol);
  // Commented out, a broken entry looks like any other comment and would never come back.
  if (off.kind !== "disabled") throw new CliError(`This entry has a name that isn't valid, so it can't be switched off: ${document.printable(l.text)}`);
  return off;
}

/** Refuses when a profile's entry and another one send the same name to different places. */
function refuseClash(doc: Doc, hosts: Iterable<string>): void {
  const wanted = new Set([...hosts].map((h) => h.toLowerCase()));
  const owner = owners(doc);
  const seen = new Map<string, number>();
  doc.lines.forEach((l, i) => {
    if (l.kind !== "entry") return;
    for (const name of l.hosts) {
      const host = name.toLowerCase();
      if (!wanted.has(host)) continue;
      const key = `${isIP(l.ip)} ${host}`;
      const before = seen.get(key);
      if (before === undefined) {
        seen.set(key, i);
        continue;
      }
      const other = doc.lines[before]!;
      const [inside, outside] = owner[i] ? [i, before] : [before, i];
      const profile = owner[inside];
      if (sameIp(other.ip, l.ip) || !profile) continue;
      const what = `${host} points to ${doc.lines[inside]!.ip} in profile ${profile.name}, but to ${doc.lines[outside]!.ip}`;
      if (owner[outside] === profile) throw new CliError(`${what} in the same profile. Take one out.`, EXIT.failed, { tries: [inside, outside].map((n) => ({ run: ["remove", host], with: ["--ip", doc.lines[n]!.ip, "--profile", profile.name] })) });
      throw new CliError(`${what} outside it. Disable that one first.`, EXIT.failed, { tries: [{ run: ["disable", host], with: ["--profile", NONE] }] });
    }
  });
}

/** Turns one profile on and all others off. Entries outside profiles are left alone. */
export function use(doc: Doc, name: string | null): Doc {
  const target = name === null ? null : find(doc, name);
  if (target && target.entries === 0) throw new CliError(`Profile ${target.name} is empty. Add to it with: hostedit add <ip> <host> --profile ${target.name}`);
  const owner = owners(doc, whole(doc));
  const lines = doc.lines.map((l, i) => {
    if (!owner[i]) return l;
    if (owner[i]!.name === target?.name) return l.kind === "disabled" ? turnOn(l) : l;
    return l.kind === "entry" ? turnOff(l) : l;
  });
  const next = { ...doc, lines };
  if (target) refuseClash(next, lines.slice(target.start + 1, target.end).flatMap((l) => l.hosts));
  return next;
}

/** Applies an edit to one profile. One that is off is edited as if it were on, then put back. */
function within(doc: Doc, p: Profile, edit: (inside: Doc) => Doc): Doc {
  const original = new Map<Line, Line>();
  // The marker comes along so that a new line gets the same line ending.
  const view = doc.lines.slice(p.start, p.end).map((l) => {
    const shown = !p.on && l.kind === "disabled" ? turnOn(l) : l;
    original.set(shown, l);
    return shown;
  });
  const lines = edit({ bom: "", lines: view }).lines.map((l) => original.get(l) ?? (p.on || l.kind !== "entry" ? l : turnOff(l)));
  return { ...doc, lines: [...doc.lines.slice(0, p.start), ...lines, ...doc.lines.slice(p.end)] };
}

/** Applies an edit to the entries that are in no profile, by hiding the others from it. */
function outside(doc: Doc, profiles: readonly Profile[], edit: (rest: Doc) => Doc): Doc {
  if (profiles.length === 0) return edit(doc);
  const owner = owners(doc, profiles);
  const hidden = new Map<Line, Line>();
  const view = doc.lines.map((l, i): Line => {
    if (!owner[i]) return l;
    const cover: Line = { ...l, kind: "other", ip: "", hosts: [] };
    hidden.set(cover, l);
    return cover;
  });
  const next = edit({ ...doc, lines: view });
  return { ...next, lines: next.lines.map((l) => hidden.get(l) ?? l) };
}

type Edit = {
  /** From --profile: a name, "none", or undefined to work it out. */
  profile: string | undefined;
  /** What to do instead when the entry's profile is off. */
  whenOff?: (p: Profile) => Doc;
  /** Set when the edit can add the name, so it needn't be there yet. */
  adds?: boolean;
};

/** Applies an edit where the name is, and asks which place when there are several. */
export function edit(doc: Doc, s: Selector, { profile, whenOff, adds }: Edit, change: (part: Doc) => Doc): Doc {
  const all = profile === undefined ? scan(doc).profiles : whole(doc);
  let target: Profile | null = null;
  if (profile !== undefined) {
    if (profile !== NONE) {
      target = find(doc, profile);
      if (!adds && !doc.lines.slice(target.start, target.end).some((l) => matches(l, s))) throw new CliError(`${s.host} isn't in profile ${profile}.`);
    }
  } else if (all.length > 0) {
    const owner = owners(doc, all);
    const places = new Set(doc.lines.flatMap((l, i) => (matches(l, s) ? [owner[i]!] : [])));
    if (places.size > 1) {
      const names = [...places].map((p) => p?.name ?? NONE);
      const said = [...places].map((p) => (p ? `profile ${p.name}` : "no profile")).join(" and ");
      throw new CliError(`${s.host} has entries in ${said}. Pick one with --profile.`, EXIT.failed, { tries: names.map((name) => ({ with: ["--profile", name] })) });
    }
    target = [...places][0] ?? null;
  }
  if (target && !target.on && whenOff) return whenOff(target);
  const next = target ? within(doc, target, change) : outside(doc, all, change);
  if (all.length > 0) refuseClash(next, [s.host]);
  return next;
}

function create(doc: Doc, name: string): Doc {
  const eol = document.defaultEol(doc);
  return document.terminated(doc, [...doc.lines, makeLine(`# hostedit:profile ${name}`, eol), makeLine("# hostedit:end", eol)]);
}

/** Refuses when the profile already sends the name somewhere else. True when it has this very entry. */
function already(doc: Doc, p: Profile, ip: string, host: string): boolean {
  const same = doc.lines.slice(p.start, p.end).filter((l) => has(l, host) && isIP(l.ip) === isIP(ip));
  const other = same.find((l) => !sameIp(l.ip, ip));
  if (other) throw new CliError(`${host} already points to ${other.ip} in profile ${p.name}. "set" changes that.`, EXIT.failed, { tries: [{ run: ["set", ip, host], with: ["--profile", p.name] }] });
  return same.length > 0;
}

/** Adds an entry to a profile, which is made if it isn't there. It takes effect only while the profile is on. */
export function add(doc: Doc, name: string, ip: string, host: string, note: string): Doc {
  const ready = whole(doc).some((p) => p.name === name) ? doc : create(doc, name);
  const p = find(ready, name);
  const there = already(ready, p, ip, host);
  const next = within(ready, p, (inside) => (there ? (note ? document.note(inside, { host, ip }, note) : inside) : document.add(inside, ip, host, note)));
  refuseClash(next, [host]);
  return next;
}

/** Adds an entry outside profiles. A name in use anywhere is in use, so what's in them counts too. */
export function addOutside(doc: Doc, ip: string, host: string, note: string): Doc {
  const owner = owners(doc);
  const at = doc.lines.findIndex((l) => l.kind === "entry" && has(l, host) && isIP(l.ip) === isIP(ip));
  const places = new Set(doc.lines.flatMap((l, i) => (has(l, host) ? [owner[i]!] : [])));
  if (at !== -1 && places.size > 1 && !doc.lines.some((l) => l.kind === "entry" && has(l, host) && sameIp(l.ip, ip))) {
    // "set" would ask which of the places is meant, so say it right away.
    const place = owner[at]?.name ?? NONE;
    throw new CliError(`${host} already points to ${doc.lines[at]!.ip}${owner[at] ? ` in profile ${place}` : ""}. "set" changes that.`, EXIT.failed, { tries: [{ run: ["set", ip, host], with: ["--profile", place] }] });
  }
  return document.add(doc, ip, host, note);
}

/** Moves entries from outside profiles into one: a host, or the whole line at a position. */
export function move(doc: Doc, name: string, s: Selector | number): Doc {
  const before = whole(doc);
  const owner = owners(doc, before);
  const wanted = (l: Line, i: number): boolean => (typeof s === "number" ? i === s : matches(l, s));
  const moving = doc.lines.filter((l, i) => !owner[i] && wanted(l, i));
  if (moving.length === 0) {
    const at = doc.lines.findIndex(wanted);
    const place = owner[at];
    if (place?.name === name) return doc;
    const what = typeof s === "number" ? doc.lines[at]!.hosts.join(" ") : s.host;
    if (!place) throw new CliError(`${what} isn't in the hosts file.`, EXIT.failed, { missing: what });
    throw new CliError(`${what} is in profile ${place.name}, not outside profiles.`);
  }
  const rest = { ...doc, lines: doc.lines.flatMap((l) => (moving.includes(l) ? (typeof s === "number" ? [] : (document.withoutHost(l, s.host) ?? [])) : [l])) };
  let next = before.some((p) => p.name === name) ? rest : create(rest, name);
  const target = find(next, name);
  // An entry in use stays in use where it can: in a profile that is on, or a new one when no other is.
  const live = target.on || (target.entries === 0 && !before.some((p) => p.on));
  const added = moving
    .map((l) => (typeof s === "number" ? l : document.only(l, s.host)))
    // Not every(): each host has to be checked, as one of them may point elsewhere.
    .filter((l) => l.hosts.filter((h) => already(next, target, l.ip, h)).length < l.hosts.length)
    .map((l) => (!live && l.kind === "entry" ? turnOff(l) : l))
    .map((l) => (l.eol ? l : { ...l, eol: document.defaultEol(next) }));
  next = { ...next, lines: [...next.lines.slice(0, target.end), ...added, ...next.lines.slice(target.end)] };
  refuseClash(next, moving.flatMap((l) => (typeof s === "number" ? l.hosts : [s.host])));
  return next;
}

/** Deletes a profile with everything in it. */
export function drop(doc: Doc, name: string): Doc {
  const p = find(doc, name);
  return { ...doc, lines: [...doc.lines.slice(0, p.start), ...doc.lines.slice(p.end + 1)] };
}
