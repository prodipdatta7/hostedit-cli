/**
 * Finding an entry by more than its host: by its alias or its note as well.
 *
 * An alias is a short name that belongs to one line. It's kept at the start of
 * the line's comment, so backups, profiles and other programs carry it along:
 *
 *   127.0.0.1 riqs.example.test # @riqs RIQS project
 *
 * A host means every entry with that name, and document.ts takes care of those.
 * An alias or a note means one whole line, and the edits here are for that.
 */
import { isIP } from "node:net";
import * as document from "./document.ts";
import { aliasOf, noteOf, type Doc, type Issue, type Line } from "./document.ts";
import { CliError, EXIT } from "./errors.ts";
import * as profiles from "./profiles.ts";
import { hostProblem, requireHost, sameIp } from "./validate.ts";

const isEntry = (l: Line): boolean => l.kind === "entry" || l.kind === "disabled";
const hasHost = (l: Line, host: string): boolean => l.hosts.some((h) => h.toLowerCase() === host);

/** Which entries to consider, from --ip and --profile. */
export type Where = { ip?: string | undefined; profile?: string | undefined };

export function requireAlias(value: string): string {
  const alias = value.toLowerCase().replace(/^@/, "");
  if (!document.ALIAS_NAME.test(alias)) throw new CliError(`"${value}" can't be an alias. Use letters, digits, - and _, up to 40 of them.`, EXIT.usage);
  return alias;
}

/** The lines a word means. A host wins over an alias, and an alias over a note. */
export function search(doc: Doc, word: string): { by: "host" | "alias" | "note"; lines: number[] } | null {
  const wanted = word.trim().toLowerCase();
  if (wanted === "") return null;
  const alias = wanted.replace(/^@/, "");
  const tests: ["host" | "alias" | "note", (l: Line) => boolean][] = [
    ["host", (l) => hasHost(l, wanted)],
    ["alias", (l) => aliasOf(l) === alias],
    ["note", (l) => noteOf(l).toLowerCase() === wanted],
  ];
  for (const [by, test] of tests) {
    const lines = doc.lines.flatMap((l, i) => (isEntry(l) && test(l) ? [i] : []));
    if (lines.length > 0) return { by, lines };
  }
  return null;
}

function described(doc: Doc, lines: readonly number[]): string {
  const owner = profiles.owners(doc);
  const shown = lines.slice(0, 10).map((i) => {
    const l = doc.lines[i]!;
    const extra = [aliasOf(l) && `alias ${aliasOf(l)}`, owner[i] && `profile ${owner[i]!.name}`].filter(Boolean).join(", ");
    return `\n  line ${i + 1}: ${l.ip} ${l.hosts.map(document.printable).join(" ")}${extra ? ` (${extra})` : ""}`;
  });
  return shown.join("") + (lines.length > 10 ? `\n  and ${lines.length - 10} more` : "");
}

const inPlace = (doc: Doc, { ip, profile }: Where): ((i: number) => boolean) => {
  const owner = profile === undefined ? [] : profiles.owners(doc);
  if (profile !== undefined && profile !== profiles.NONE) profiles.find(doc, profile);
  return (i) => (ip === undefined || sameIp(doc.lines[i]!.ip, ip)) && (profile === undefined || (owner[i]?.name ?? profiles.NONE) === profile);
};

/** The one line that an alias or a note means, or null when the word is a host, in the file or not. */
export function pick(doc: Doc, word: string, where: Where = {}): number | null {
  const found = search(doc, word);
  if (!found) {
    if (!hostProblem(word)) return null;
    if (!/\s/.test(word.trim())) requireHost(word);
    throw new CliError(`No entry has the host, alias or note "${word}".`, EXIT.failed, { missing: word });
  }
  if (found.by === "host") return null;
  const lines = found.lines.filter(inPlace(doc, where));
  if (lines.length === 1) return lines[0]!;
  if (lines.length === 0) throw new CliError(`The entry with the ${found.by} "${word}" is somewhere else:${described(doc, found.lines)}`);
  if (found.by === "alias") throw new CliError(`${lines.length} entries have the alias "${word}", and it has to be unique:${described(doc, lines)}\nGive one of them another with: hostedit alias <host> <alias>`);
  // A host on a line with others would mean less than the note does, so it's no replacement.
  const names = lines.flatMap((i) => aliasOf(doc.lines[i]!) ?? (doc.lines[i]!.hosts.length === 1 ? doc.lines[i]!.hosts[0]! : []));
  const tries = [...new Set(names)].slice(0, 3).map((name) => ({ swap: [word, name] as const }));
  throw new CliError(`${lines.length} entries have the note "${word}":${described(doc, lines)}\nSay which one with its host or alias.`, EXIT.failed, { tries });
}

/** The one line a word means, for what only a single line can have. */
export function one(doc: Doc, word: string, where: Where): number {
  const picked = pick(doc, word, where);
  if (picked !== null) return picked;
  const all = search(doc, word)?.lines ?? [];
  const lines = all.filter(inPlace(doc, where));
  if (all.length === 0) throw new CliError(`${word} isn't in the hosts file.`, EXIT.failed, { missing: word });
  if (lines.length === 0) throw new CliError(`${word} is somewhere else:${described(doc, all)}`);
  const owner = profiles.owners(doc);
  const places = [...new Set(lines.map((i) => owner[i]?.name ?? profiles.NONE))];
  if (places.length > 1) throw new CliError(`${word} has several entries:${described(doc, lines)}\nPick one with --profile.`, EXIT.failed, { tries: places.map((name) => ({ with: ["--profile", name] })) });
  const ips = [...new Set(lines.map((i) => doc.lines[i]!.ip))];
  if (ips.some((ip) => !sameIp(ip, ips[0]!))) throw new CliError(`${word} has several entries:${described(doc, lines)}\nPick one with --ip.`, EXIT.failed, { tries: ips.map((ip) => ({ with: ["--ip", ip] })) });
  return lines.find((i) => doc.lines[i]!.kind === "entry") ?? lines[0]!;
}

/** The host to look at for a word, for a command that takes a single one. */
export function hostOf(doc: Doc, word: string): string {
  const at = pick(doc, word);
  if (at === null) return requireHost(word);
  const { hosts } = doc.lines[at]!;
  if (hosts.length > 1) throw new CliError(`"${word}" is an entry with several hosts. Pick one: ${hosts.map(document.printable).join(", ")}`);
  return requireHost(hosts[0]!);
}

const replace = (doc: Doc, at: number, line: Line): Doc => (line === doc.lines[at] ? doc : { ...doc, lines: doc.lines.map((l, i) => (i === at ? line : l)) });

/** Gives a line an alias, or takes it off with null. */
export function setAlias(doc: Doc, at: number, alias: string | null): Doc {
  if (alias !== null) {
    const host = doc.lines.findIndex((l) => isEntry(l) && hasHost(l, alias));
    if (host !== -1) throw new CliError(`"${alias}" is a host in the file already (line ${host + 1}), so it can't be an alias too.`);
    const taken = doc.lines.findIndex((l, i) => i !== at && isEntry(l) && aliasOf(l) === alias);
    if (taken !== -1) throw new CliError(`The alias "${alias}" is taken:${described(doc, [taken])}`);
  }
  const line = doc.lines[at]!;
  return replace(doc, at, document.withLabel(line, alias, noteOf(line)));
}

/** Gives a whole line another end time, or none. */
export function expire(doc: Doc, at: number, until: Date | null): Doc {
  const line = doc.lines[at]!;
  return replace(doc, at, document.withLabel(line, aliasOf(line), noteOf(line), { since: document.timesOf(line).since, until }));
}

/** Refuses a new host that would hide an alias. */
export function refuseAlias(doc: Doc, ip: string, host: string): void {
  const found = search(doc, host);
  if (found?.by === "alias") throw new CliError(`"${host}" is an alias:${described(doc, found.lines)}\n"set" changes that entry's address.`, EXIT.failed, { tries: [{ run: ["set", ip, host] }] });
}

export const note = (doc: Doc, at: number, text: string): Doc => replace(doc, at, document.withLabel(doc.lines[at]!, aliasOf(doc.lines[at]!), text));

export const disable = (doc: Doc, at: number): Doc => (doc.lines[at]!.kind === "entry" ? replace(doc, at, profiles.turnOff(doc.lines[at]!)) : doc);

/** Refuses when a line in use, or in the same profile, sends one of its hosts elsewhere. */
function refuseClash(doc: Doc, at: number): void {
  const line = doc.lines[at]!;
  const owner = profiles.owners(doc);
  const home = owner[at];
  const peers = doc.lines.filter((l, i) => i !== at && isIP(l.ip) === isIP(line.ip) && (line.kind === "entry" ? l.kind === "entry" : home && !home.on && owner[i] === home));
  for (const host of line.hosts.map((h) => h.toLowerCase())) {
    const other = peers.find((l) => hasHost(l, host) && !sameIp(l.ip, line.ip));
    if (other) throw new CliError(`${host} already points to ${other.ip}. Disable that first.`, EXIT.failed, { tries: [{ run: ["disable", host], with: ["--ip", other.ip] }] });
  }
}

export function enable(doc: Doc, at: number): Doc {
  const line = doc.lines[at]!;
  if (line.kind === "entry") return doc;
  const home = profiles.owners(doc)[at];
  if (home && !home.on) throw new CliError(`${line.hosts.map(document.printable).join(" ")} is in profile ${home.name}, which is off.`, EXIT.failed, { tries: [{ run: ["use", home.name] }] });
  // Turning it on would only repeat what is in effect already.
  if (line.hosts.every((h) => doc.lines.some((l) => l.kind === "entry" && sameIp(l.ip, line.ip) && hasHost(l, h.toLowerCase())))) return doc;
  const next = replace(doc, at, profiles.turnOn(line));
  refuseClash(next, at);
  return next;
}

export function remove(doc: Doc, at: number, word: string, includeDisabled = false): Doc {
  const home = profiles.owners(doc)[at];
  if (doc.lines[at]!.kind === "disabled" && !includeDisabled && !(home && !home.on)) {
    throw new CliError(`"${word}" is only there as a disabled entry. --all deletes that too.`, EXIT.failed, { tries: [{ with: ["--all"] }] });
  }
  return { ...doc, lines: doc.lines.filter((_, i) => i !== at) };
}

/** Changes the address, and the note if there is one. A disabled entry stays disabled. */
export function set(doc: Doc, at: number, ip: string, text: string): Doc {
  const line = doc.lines[at]!;
  if (sameIp(line.ip, ip) && !text) return doc;
  const next = replace(doc, at, document.withIp(line, ip, text));
  refuseClash(next, at);
  return next;
}

/** Aliases that can't do their job. hostedit doesn't make these, but a person with an editor can. */
export function check(doc: Doc): Issue[] {
  const named = doc.lines.flatMap((l, i) => (isEntry(l) && aliasOf(l) !== null ? [{ line: i + 1, alias: aliasOf(l)! }] : []));
  if (named.length === 0) return [];
  const hosts = new Map<string, number>();
  doc.lines.forEach((l, i) => {
    if (isEntry(l)) for (const h of l.hosts) if (!hosts.has(h.toLowerCase())) hosts.set(h.toLowerCase(), i + 1);
  });
  const first = new Map<string, number>();
  return named.flatMap(({ line, alias }) => {
    const before = first.get(alias);
    if (before !== undefined) return [{ line, message: `the alias "${alias}" is already on line ${before}` }];
    first.set(alias, line);
    return hosts.has(alias) ? [{ line, message: `the alias "${alias}" is also a host, on line ${hosts.get(alias)}` }] : [];
  });
}
