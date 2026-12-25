/**
 * Project files: the hosts entries a project needs, committed with it.
 *
 * A project file, `.hostedit`, is an ordinary hosts file with a name at the top:
 *
 *   # hostedit:project shop
 *   127.0.0.1 shop.test api.shop.test
 *
 * Applied, its entries go into a block of their own in the hosts file, which
 * is replaced as a whole the next time. A project file may come from anywhere,
 * so nothing in it is trusted: whatever isn't plainly an entry is refused.
 */
import { isIP } from "node:net";
import * as document from "./document.ts";
import { aliasOf, makeLine, noteOf, type Doc, type Issue, type Line } from "./document.ts";
import { CliError, EXIT } from "./errors.ts";
import * as profiles from "./profiles.ts";
import { closest } from "./suggest.ts";
import { withTimes } from "./times.ts";
import { destination, hostProblem, requireIp, sameIp } from "./validate.ts";

export const FILE = ".hostedit";
const START = /^[ \t]*#[ \t]*hostedit:project(?:[ \t]+(.*?))?[ \t]*$/i;
const END = /^[ \t]*#[ \t]*hostedit:project-end[ \t]*$/i;
const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** Far more than a project needs, and still few enough to look through before agreeing. */
const MOST_BYTES = 64 * 1024;
const MOST_HOSTS = 500;
/** Characters that can make a line look different from what it is. */
const DECEIVING = /[\x00-\x08\x0a-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufffd]/;

export type Project = { name: string; entries: readonly { ip: string; hosts: readonly string[]; alias: string | null; note: string }[] };
/** `start` and `end` are the positions of the two marker lines. */
export type Block = { name: string; start: number; end: number };

export function requireProject(value: string): string {
  const name = value.toLowerCase();
  if (!NAME.test(name)) throw new CliError(`"${value}" can't be a project name. Use letters, digits, - and _, up to 40 of them.`, EXIT.usage);
  return name;
}

/** Reads a project file, and refuses all of it if any part is wrong. */
export function read(bytes: Buffer, isProtected: (host: string) => boolean, platform: NodeJS.Platform = process.platform): Project {
  if (bytes.length > MOST_BYTES) throw new CliError("The project file is too big. It can have up to 64 KB.");
  const doc = document.parse(bytes);
  const wrong = (at: number, what: string): CliError => new CliError(`Line ${at + 1} of the project file ${what}. Nothing was changed.`);
  let name: string | null = null;
  let count = 0;
  const seen = new Map<string, string>();
  const found: { ip: string; hosts: string[]; alias: string | null; note: string }[] = [];
  doc.lines.forEach((l, i) => {
    const start = START.exec(l.text);
    if (start) {
      if (name !== null) throw wrong(i, "names a second project");
      const given = document.printable(start[1] ?? "").toLowerCase();
      if (!NAME.test(given)) throw wrong(i, "needs a project name of letters, digits, - and _");
      name = given;
      return;
    }
    if (l.kind === "invalid") throw wrong(i, "isn't an entry or a comment");
    if (l.kind !== "entry") return;
    const ip = requireIp(l.ip, platform);
    const alias = aliasOf(l);
    const note = noteOf(l);
    if (DECEIVING.test(note)) throw wrong(i, "has invisible or control characters in its comment");
    const hosts = l.hosts.map((h) => h.toLowerCase()).filter((host) => {
      const problem = hostProblem(host);
      if (problem) throw wrong(i, `has a bad name: "${document.printable(host)}" ${problem}`);
      if (isProtected(host)) throw wrong(i, `sets ${host}, which this computer relies on. A project can't do that`);
      const key = `${isIP(ip)} ${host}`;
      const before = seen.get(key);
      if (before !== undefined && !sameIp(before, ip)) throw wrong(i, `sends ${host} to ${ip}, but an earlier line says ${before}`);
      seen.set(key, ip);
      return before === undefined;
    });
    count += hosts.length;
    if (count > MOST_HOSTS) throw new CliError(`The project file has more than ${MOST_HOSTS} names, so hostedit won't use it.`);
    if (hosts.length > 0) found.push({ ip, hosts, alias, note });
  });
  if (name === null) throw new CliError('The project file doesn\'t name its project. It needs a line like: # hostedit:project shop');
  return { name, entries: found };
}

/** What a project file for these entries looks like. */
export function write(name: string, lines: readonly Line[]): string {
  const plain = lines.map((l) => withTimes(l.kind === "disabled" ? profiles.turnOn(l) : l, { since: null, until: null })).map((l) => document.printable(l.text).trim());
  return [`# hostedit:project ${name}`, "# To use these entries, run in this folder: hostedit apply", ...plain, ""].join("\n");
}

/** The projects in the hosts file, and what is wrong with their blocks. */
export function scan(doc: Doc): { projects: Block[]; issues: Issue[] } {
  const projects: Block[] = [];
  const issues: Issue[] = [];
  let open: { name: string; start: number; good: boolean } | null = null;
  doc.lines.forEach((l, i) => {
    if (l.kind !== "other" || !l.text.includes(":")) return;
    const start = START.exec(l.text);
    if (start) {
      if (open) issues.push({ line: open.start + 1, message: `project "${open.name}" has no "# hostedit:project-end" before the next one starts` });
      const name = document.printable(start[1] ?? "").toLowerCase();
      const valid = NAME.test(name);
      const repeated = projects.some((p) => p.name === name);
      if (!valid) issues.push({ line: i + 1, message: `"${name}" isn't a valid project name` });
      else if (repeated) issues.push({ line: i + 1, message: `there is already a project "${name}" above` });
      open = { name, start: i, good: valid && !repeated };
    } else if (END.test(l.text)) {
      if (!open) issues.push({ line: i + 1, message: '"# hostedit:project-end" without a project before it' });
      else if (open.good) projects.push({ name: open.name, start: open.start, end: i });
      open = null;
    }
  });
  const left = open as { name: string; start: number } | null;
  if (left) issues.push({ line: left.start + 1, message: `project "${left.name}" has no "# hostedit:project-end"` });
  if (projects.length > 0) {
    const groups = profiles.scan(doc).profiles;
    for (const p of projects) {
      const mixed = groups.find((g) => g.start < p.end && g.end > p.start);
      if (mixed) issues.push({ line: p.start + 1, message: `project "${p.name}" and profile "${mixed.name}" overlap` });
    }
  }
  return { projects, issues };
}

function whole(doc: Doc): Block[] {
  const { projects, issues } = scan(doc);
  if (issues[0]) throw new CliError(`Projects can't be changed until this is fixed. Line ${issues[0].line}: ${issues[0].message}.`);
  return projects;
}

/** The project each line is from. */
export function owners(doc: Doc): (string | null)[] {
  const owner: (string | null)[] = doc.lines.map(() => null);
  for (const p of scan(doc).projects) for (let i = p.start + 1; i < p.end; i++) owner[i] = p.name;
  return owner;
}

export type Applied = {
  doc: Doc;
  /** Entries this adds that lead to an address on the internet. */
  exposed: string[];
  /** Names that were in the hosts file already, with the same address. */
  present: string[];
  /** Aliases that are in use for something else. */
  taken: string[];
};

/** Makes the project's block hold exactly what its file says, less what is in the hosts file anyway. */
export function apply(doc: Doc, project: Project): Applied {
  const old = whole(doc).find((p) => p.name === project.name);
  const own = (i: number): boolean => old !== undefined && i > old.start && i < old.end;
  const rest = doc.lines.map((l, i): Line => (own(i) ? { ...l, kind: "other", hosts: [] } : l));
  const active = new Map<string, number[]>();
  const names = new Set<string>();
  const aliases = new Set<string>();
  rest.forEach((l, i) => {
    if (l.kind !== "entry" && l.kind !== "disabled") return;
    const alias = aliasOf(l);
    if (alias) aliases.add(alias);
    for (const h of l.hosts) {
      names.add(h.toLowerCase());
      const key = `${isIP(l.ip)} ${h.toLowerCase()}`;
      if (l.kind === "entry") active.set(key, [...(active.get(key) ?? []), i]);
    }
  });
  for (const e of project.entries) for (const h of e.hosts) names.add(h);

  // An entry that is there as it should be stays, with the time it was turned on.
  const kept = new Map(old ? doc.lines.slice(old.start + 1, old.end).map((l) => [withTimes(l, { since: null, until: null }).text, l]) : []);
  const present: string[] = [];
  const taken: string[] = [];
  const lines: Line[] = [];
  const eol = document.defaultEol(doc);
  const place = profiles.owners(doc);
  for (const e of project.entries) {
    const hosts = e.hosts.filter((host) => {
      const same = active.get(`${isIP(e.ip)} ${host}`) ?? [];
      const other = same.find((i) => !sameIp(doc.lines[i]!.ip, e.ip));
      if (other !== undefined) {
        const { ip } = doc.lines[other]!;
        const profile = place[other];
        throw new CliError(`Project ${project.name} needs ${host} to point to ${e.ip}, but line ${other + 1} says ${ip}${profile ? ` (profile ${profile.name})` : ""}.\nNothing was changed. Turn that one off first.`, EXIT.failed, {
          tries: [profile ? { run: ["use"], with: ["--none"] } : { run: ["disable", host], with: ["--ip", ip] }],
        });
      }
      if (same.length > 0) present.push(host);
      else if (aliases.has(host)) throw new CliError(`Project ${project.name} needs the host ${host}, but you use that as an alias.`, EXIT.failed, { tries: [{ run: ["alias", host], with: ["--clear"] }] });
      return same.length === 0;
    });
    if (hosts.length === 0) continue;
    const free = e.alias !== null && !names.has(e.alias) && !aliases.has(e.alias);
    if (e.alias !== null && !free) taken.push(e.alias);
    if (free) aliases.add(e.alias!);
    const line = document.withLabel(makeLine(`${e.ip} ${hosts.join(" ")}`, eol), free ? e.alias : null, e.note);
    lines.push(kept.get(line.text) ?? line);
  }

  const before = old ? doc.lines.slice(old.start + 1, old.end).map((l) => l.text) : [];
  const exposed = lines.filter((l) => destination(l.ip) === "internet" && !before.includes(l.text)).map((l) => `${l.ip} ${l.hosts.join(" ")}`);
  const result = { exposed, present, taken };
  if (before.length === lines.length && before.every((text, i) => text === lines[i]!.text)) return { doc, ...result };
  if (lines.length === 0) return { doc: old ? drop(doc, project.name) : doc, ...result };
  if (old) return { doc: { ...doc, lines: [...doc.lines.slice(0, old.start + 1), ...lines, ...doc.lines.slice(old.end)] }, ...result };
  // A file that doesn't end in a line break still doesn't, and that's how drop() knows to put it back.
  const open = doc.lines.length > 0 && doc.lines.at(-1)!.eol === "";
  const block = [makeLine(`# hostedit:project ${project.name}`, eol), ...lines, makeLine("# hostedit:project-end", open ? "" : eol)];
  return { doc: document.terminated(doc, [...doc.lines, ...block]), ...result };
}

/** Takes a project's entries out again. */
export function drop(doc: Doc, name: string): Doc {
  const all = whole(doc);
  const p = all.find((b) => b.name === name);
  if (!p) {
    const guess = closest(name, all.map((b) => b.name));
    const hint = all.length > 0 ? ` There is: ${all.map((b) => b.name).join(", ")}.` : " No project is.";
    throw new CliError(`Project ${name} isn't in the hosts file.${hint}`, EXIT.failed, { tries: guess ? [{ swap: [name, guess] }] : [] });
  }
  const before = doc.lines.slice(0, p.start);
  const after = doc.lines.slice(p.end + 1);
  if (doc.lines[p.end]!.eol === "" && before.length > 0) before[before.length - 1] = { ...before.at(-1)!, eol: "" };
  return { ...doc, lines: [...before, ...after] };
}
