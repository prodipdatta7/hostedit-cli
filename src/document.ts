/**
 * The hosts file as a list of lines. Lines nobody asked to change keep their
 * exact bytes: spacing, comments, line endings and byte-order mark included.
 *
 * Text is held as latin1, one character per byte, so a comment saved in any
 * single-byte or UTF-8 encoding survives a read and a write untouched.
 */
import { isIP } from "node:net";
import { CliError, EXIT } from "./errors.ts";
import { hostProblem, sameIp } from "./validate.ts";

export type Line = {
  readonly text: string;
  readonly eol: string;
  readonly kind: "entry" | "disabled" | "other" | "invalid";
  readonly ip: string;
  readonly hosts: readonly string[];
};

export type Doc = { readonly bom: string; readonly lines: readonly Line[] };

const UTF8_BOM = "\xef\xbb\xbf";
const encode = (s: string): string => Buffer.from(s, "utf8").toString("latin1");
const decode = (s: string): string => Buffer.from(s, "latin1").toString("utf8");
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const family = (ip: string): number => isIP(ip);

function splitEntry(body: string): { ip: string; hosts: string[] } | null {
  const [ip, ...hosts] = body.trim().split(/[ \t]+/);
  return ip && isIP(ip) && hosts.length > 0 ? { ip, hosts } : null;
}

export function makeLine(text: string, eol: string): Line {
  const hash = text.indexOf("#");
  const body = hash === -1 ? text : text.slice(0, hash);
  if (body.trim() !== "") {
    const entry = splitEntry(body);
    return entry ? { text, eol, kind: "entry", ...entry } : { text, eol, kind: "invalid", ip: "", hosts: [] };
  }
  if (hash !== -1) {
    // A commented-out entry, as opposed to a comment in prose.
    const entry = splitEntry(text.slice(hash + 1).split("#")[0]!);
    if (entry && entry.hosts.every((h) => !hostProblem(h))) return { text, eol, kind: "disabled", ...entry };
  }
  return { text, eol, kind: "other", ip: "", hosts: [] };
}

export function parse(bytes: Buffer): Doc {
  let raw = bytes.toString("latin1");
  if (raw.includes("\0")) {
    throw new CliError("This file isn't plain text in an 8-bit or UTF-8 encoding (it may be UTF-16), so hostedit won't touch it.");
  }
  const bom = raw.startsWith(UTF8_BOM) ? UTF8_BOM : "";
  raw = raw.slice(bom.length);
  const lines: Line[] = [];
  for (const m of raw.matchAll(/([^\n]*?)(\r?\n|$)/g)) {
    if (m[0] !== "") lines.push(makeLine(m[1]!, m[2]!));
  }
  return { bom, lines };
}

export function serialize(doc: Doc): Buffer {
  return Buffer.from(doc.bom + doc.lines.map((l) => l.text + l.eol).join(""), "latin1");
}

function commentOf(line: Line): string {
  const start = line.kind === "disabled" ? line.text.indexOf("#") + 1 : 0;
  const hash = line.text.indexOf("#", start);
  return hash === -1 ? "" : decode(line.text.slice(hash + 1)).trim();
}

export const ALIAS_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const ALIAS = /^@([a-z0-9][a-z0-9_-]{0,39})(?:[ \t]+(.*))?$/is;

/** The short name an entry can be called by, kept as "@name" at the start of its comment. */
export const aliasOf = (line: Line): string | null => (line.text.includes("@") ? (ALIAS.exec(commentOf(line))?.[1]!.toLowerCase() ?? null) : null);

/** When the entry was turned on, and when it's meant to end. times.ts has the rest. */
export type Times = { readonly since: Date | null; readonly until: Date | null };
const NO_TIMES: Times = { since: null, until: null };
const TIME = "\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\dZ";
const TIMES = new RegExp(`^\\((?:since (${TIME})(?:, until (${TIME}))?|until (${TIME}))\\)(?:[ \\t]+(.*))?$`, "s");

const toDate = (text: string | undefined): Date | null => {
  const date = text === undefined ? null : new Date(`${text.slice(0, 10)}T${text.slice(11)}`);
  return date && !Number.isNaN(date.getTime()) ? date : null;
};
const fromDate = (date: Date): string => date.toISOString().replace("T", " ").replace(/:\d\d\.\d+Z$/, "Z");

/** What follows the alias: the times, if any, and the note. */
function rest(line: Line): { times: Times; note: string } {
  const comment = commentOf(line);
  const alias = ALIAS.exec(comment);
  const text = alias ? (alias[2] ?? "") : comment;
  const found = TIMES.exec(text);
  const times = found ? { since: toDate(found[1]), until: toDate(found[2] ?? found[3]) } : NO_TIMES;
  // One that isn't a real date is just a note.
  return times.since || times.until ? { times, note: found![4] ?? "" } : { times: NO_TIMES, note: text };
}

export const timesOf = (line: Line): Times => (line.text.includes("(") ? rest(line).times : NO_TIMES);

/** The comment without the alias and the times. */
export const noteOf = (line: Line): string => rest(line).note;

/** Refuses a note that would read as an alias. */
export function requireNote(text: string): string {
  const found = ALIAS.exec(text);
  if (found) throw new CliError(`A note can't start with "@${found[1]}", because that's how an alias is written. To set one, use: hostedit alias <entry> ${found[1]}`, EXIT.usage);
  if (TIMES.test(text)) throw new CliError("A note can't start with times in brackets, because that's how hostedit keeps them.", EXIT.usage);
  return text;
}

/** Safe to print: decoded, with control characters (terminal escapes) removed. */
export function printable(text: string): string {
  return decode(text).replace(/\t/g, "    ").replace(/[\x00-\x1f\x7f-\x9f]/g, "\ufffd");
}

export function defaultEol(doc: Doc, platform: NodeJS.Platform = process.platform): string {
  const crlf = doc.lines.filter((l) => l.eol === "\r\n").length;
  const lf = doc.lines.filter((l) => l.eol === "\n").length;
  if (crlf === lf) return platform === "win32" ? "\r\n" : "\n";
  return crlf > lf ? "\r\n" : "\n";
}

function newLine(ip: string, host: string, comment: string, eol: string): Line {
  return makeLine(`${ip} ${host}${comment ? encode(` # ${comment}`) : ""}`, eol);
}

/** Splits a line around its address: [before, address, names, trailing comment]. */
function pieces(line: Line): [string, string, string, string] {
  const start = line.kind === "disabled" ? line.text.indexOf("#") + 1 : 0;
  const m = /^([ \t]*)([^ \t]+)([^#]*)(.*)$/s.exec(line.text.slice(start))!;
  return [line.text.slice(0, start) + m[1]!, m[2]!, m[3]!, m[4]!];
}

/** The line without that name, or null when no name is left on it. */
export function withoutHost(line: Line, host: string): Line | null {
  if (line.hosts.every((h) => sameName(h, host))) return null;
  const [before, ip, names, comment] = pieces(line);
  const kept = names.replace(/[ \t]+([^ \t]+)/g, (all, name: string) => (sameName(name, host) ? "" : all));
  return makeLine(before + ip + kept + comment, line.eol);
}

/** The line with another alias and note, or without them. They belong to the whole line, and so do its times. */
export function withLabel(line: Line, alias: string | null, note: string, times: Times = timesOf(line)): Line {
  const now = timesOf(line);
  if (aliasOf(line) === alias && noteOf(line) === note && +now.since! === +times.since! && +now.until! === +times.until!) return line;
  const [before, ip, names] = pieces(line);
  const said = [times.since && `since ${fromDate(times.since)}`, times.until && `until ${fromDate(times.until)}`].filter(Boolean).join(", ");
  const comment = [alias && `@${alias}`, said && `(${said})`, note].filter(Boolean).join(" ");
  return makeLine(before + ip + names.trimEnd() + (comment ? encode(` # ${comment}`) : ""), line.eol);
}

const withNote = (line: Line, note: string): Line => withLabel(line, aliasOf(line), note);

/** The line with another address, and another note if one is given. */
export function withIp(line: Line, ip: string, note: string): Line {
  const [before, , names, comment] = pieces(line);
  const moved = makeLine(before + ip + names + comment, line.eol);
  return note ? withNote(moved, note) : moved;
}

const has = (line: Line, host: string): boolean => line.hosts.some((h) => sameName(h, host));

/** Splices after an unterminated last line would glue two lines together. */
export function terminated(doc: Doc, lines: Line[]): Doc {
  const eol = defaultEol(doc);
  return { ...doc, lines: lines.map((l, i) => (l.eol === "" && i < lines.length - 1 ? { ...l, eol } : l)) };
}

function append(doc: Doc, line: Line): Doc {
  return terminated(doc, [...doc.lines, line]);
}

export function add(doc: Doc, ip: string, host: string, comment = ""): Doc {
  const active = doc.lines.filter((l) => l.kind === "entry" && has(l, host) && family(l.ip) === family(ip));
  if (active.some((l) => sameIp(l.ip, ip))) {
    // It's there already, so all that's left to do is the note.
    return comment ? { ...doc, lines: doc.lines.map((l) => (active.includes(l) && sameIp(l.ip, ip) ? withNote(l, comment) : l)) } : doc;
  }
  if (active.length > 0) {
    throw new CliError(`${host} already points to ${active[0]!.ip}. "set" changes that.`, EXIT.failed, { tries: [{ run: ["set", ip, host] }] });
  }
  return append(doc, newLine(ip, host, comment, defaultEol(doc)));
}

/** Makes `ip` the only active address of its family for `host`. */
export function set(doc: Doc, ip: string, host: string, comment = ""): Doc {
  const matches = (l: Line): boolean => l.kind === "entry" && has(l, host) && family(l.ip) === family(ip);
  const active = doc.lines.filter(matches);
  if (active.length === 0) return add(doc, ip, host, comment);
  if (active.length === 1 && sameIp(active[0]!.ip, ip) && !comment) return doc;
  const keep = active.find((l) => sameIp(l.ip, ip)) ?? active[0]!;
  const lines = doc.lines.flatMap((l): Line[] => {
    if (!matches(l)) return [l];
    const rest = withoutHost(l, host);
    if (l !== keep) return rest ? [rest] : [];
    if (sameIp(l.ip, ip) && !comment) return [l];
    return rest ? [rest, newLine(ip, host, comment, l.eol)] : [withIp(l, ip, comment)];
  });
  return terminated(doc, lines);
}

export type Selector = { host: string; ip?: string | undefined };

const selects = (s: Selector, l: Line): boolean => has(l, s.host) && (s.ip === undefined || sameIp(l.ip, s.ip));
const describe = (s: Selector): string => (s.ip === undefined ? s.host : `${s.host} at ${s.ip}`);

/** Changes the note and nothing else. A disabled entry stays disabled. */
export function note(doc: Doc, s: Selector, text: string): Doc {
  const found = doc.lines.filter((l) => (l.kind === "entry" || l.kind === "disabled") && selects(s, l));
  if (found.length === 0) throw new CliError(`${describe(s)} isn't in the hosts file.`, EXIT.failed, { missing: s.host });
  const other = found.find((l) => !sameIp(l.ip, found[0]!.ip));
  if (other) throw new CliError(`${s.host} has entries for ${found[0]!.ip} and ${other.ip}. Pick one with --ip.`, EXIT.failed, { tries: [found[0]!.ip, other.ip].map((ip) => ({ with: ["--ip", ip] })) });
  return { ...doc, lines: doc.lines.map((l) => (found.includes(l) ? withNote(l, text) : l)) };
}

export function remove(doc: Doc, s: Selector, includeDisabled = false): Doc {
  const lines = doc.lines.flatMap((l): Line[] => {
    if (!(l.kind === "entry" || (includeDisabled && l.kind === "disabled")) || !selects(s, l)) return [l];
    const rest = withoutHost(l, s.host);
    return rest ? [rest] : [];
  });
  if (lines.length === doc.lines.length && lines.every((l, i) => l === doc.lines[i])) {
    if (doc.lines.some((l) => l.kind === "disabled" && selects(s, l))) {
      throw new CliError(`${describe(s)} is only there as a disabled entry. --all deletes that too.`, EXIT.failed, { tries: [{ with: ["--all"] }] });
    }
    throw new CliError(`${describe(s)} isn't in the hosts file.`, EXIT.failed, { missing: s.host });
  }
  return terminated(doc, lines);
}

/** The line with that name and no other. The alias stays behind with the other names, as two lines can't share it. */
export function only(line: Line, host: string): Line {
  if (line.hosts.every((h) => sameName(h, host))) return line;
  const [before, ip, , comment] = pieces(line);
  return withLabel(makeLine(`${before}${ip} ${host}${comment ? ` ${comment}` : ""}`, line.eol), null, noteOf(line));
}

/** Gives the entries in use for that name another end time, or none. Names that share the line keep theirs. */
export function expire(doc: Doc, s: Selector, until: Date | null): Doc {
  const kind = doc.lines.some((l) => l.kind === "entry" && selects(s, l)) ? "entry" : "disabled";
  const lines = doc.lines.flatMap((l) => {
    if (l.kind !== kind || !selects(s, l) || +timesOf(l).until! === +until!) return [l];
    return extract(l, s.host, (t) => t).map((own) => (has(own, s.host) ? withLabel(own, aliasOf(own), noteOf(own), { since: timesOf(own).since, until }) : own));
  });
  return terminated(doc, lines);
}

/** Moves one name to a line of its own, leaving its neighbours as they are. */
function extract(line: Line, host: string, convert: (text: string) => string): Line[] {
  const rest = withoutHost(line, host);
  // Two lines need a line break between them, and terminated() sees to that.
  const own = only(line, host);
  const converted = makeLine(convert(own.text), own.eol);
  return rest ? [rest, converted] : [converted];
}

export function disable(doc: Doc, s: Selector): Doc {
  if (!doc.lines.some((l) => l.kind === "entry" && selects(s, l))) {
    if (doc.lines.some((l) => l.kind === "disabled" && selects(s, l))) return doc;
    throw new CliError(`${describe(s)} isn't in the hosts file.`, EXIT.failed, { missing: s.host });
  }
  const lines = doc.lines.flatMap((l) => (l.kind === "entry" && selects(s, l) ? extract(l, s.host, (t) => `# ${t}`) : [l]));
  return terminated(doc, lines);
}

export function enable(doc: Doc, s: Selector): Doc {
  const active = doc.lines.filter((l) => l.kind === "entry" && has(l, s.host));
  const disabled = doc.lines.filter((l) => l.kind === "disabled" && selects(s, l));
  if (disabled.length === 0) {
    if (active.some((l) => selects(s, l))) return doc;
    throw new CliError(`There is no disabled entry for ${describe(s)}.`, EXIT.failed, { missing: s.host });
  }
  const chosen = new Set<Line>();
  for (const fam of [4, 6]) {
    const options = disabled.filter((l) => family(l.ip) === fam);
    const first = options[0];
    if (!first) continue;
    const other = options.find((l) => !sameIp(l.ip, first.ip));
    if (other) {
      throw new CliError(`${s.host} has disabled entries for ${first.ip} and ${other.ip}. Pick one with --ip.`, EXIT.failed, { tries: [first.ip, other.ip].map((ip) => ({ with: ["--ip", ip] })) });
    }
    const current = active.filter((l) => family(l.ip) === fam);
    if (current.some((l) => sameIp(l.ip, first.ip))) continue;
    if (current[0]) {
      throw new CliError(
        `${s.host} already points to ${current[0].ip}. Disable that first.`,
        EXIT.failed,
        { tries: [{ run: ["disable", s.host], with: ["--ip", current[0].ip] }] },
      );
    }
    chosen.add(first);
  }
  if (chosen.size === 0) return doc;
  const lines = doc.lines.flatMap((l) => (chosen.has(l) ? extract(l, s.host, (t) => t.replace(/^[ \t]*# ?/, "")) : [l]));
  return terminated(doc, lines);
}

export type Issue = { line: number; message: string };

export function check(doc: Doc): Issue[] {
  const issues: Issue[] = [];
  const seen = new Map<string, { ip: string; line: number }>();
  doc.lines.forEach((l, i) => {
    const line = i + 1;
    if (l.kind === "invalid") issues.push({ line, message: `not an entry or a comment: ${printable(l.text)}` });
    if (l.kind !== "entry") return;
    for (const host of l.hosts) {
      const problem = hostProblem(host);
      if (problem) issues.push({ line, message: `"${printable(host)}" ${problem}` });
      const key = `${family(l.ip)} ${host.toLowerCase()}`;
      const before = seen.get(key);
      if (!before) seen.set(key, { ip: l.ip, line });
      else if (sameIp(before.ip, l.ip)) issues.push({ line, message: `${host} is a repeat of line ${before.line}` });
      else issues.push({ line, message: `${host} points to ${l.ip}, but line ${before.line} says ${before.ip}` });
    }
  });
  return issues;
}

export type DiffRow = { sign: "+" | "-"; line: number; text: string };

/** Lines are only ever dropped, replaced or inserted in place, so one pass is enough. */
export function diff(before: Doc, after: Doc): DiffRow[] {
  const a = before.lines.map((l) => l.text);
  const b = after.lines.map((l) => l.text);
  const inB = new Set(b);
  const lastInA = new Map(a.map((text, n) => [text, n]));
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || !inB.has(a[i]!) || (lastInA.get(b[j]!) ?? -1) >= i)) {
      rows.push({ sign: "-", line: i + 1, text: a[i]! });
      i++;
    } else {
      rows.push({ sign: "+", line: j + 1, text: b[j]! });
      j++;
    }
  }
  return rows;
}
