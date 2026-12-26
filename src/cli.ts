#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getAsset, isSea } from "node:sea";
import { createInterface, emitKeypressEvents } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { complete, script, SHELLS } from "./completion.ts";
import { examine, type Check } from "./doctor.ts";
import * as document from "./document.ts";
import type { Doc } from "./document.ts";
import * as entries from "./entries.ts";
import { ChangedError, CliError, EXIT, INTERNAL, PermissionError, type Help, type Try } from "./errors.ts";
import { lay, rebuild, type Explained } from "./explain.ts";
import * as live from "./live.ts";
import * as platform from "./platform.ts";
import * as profiles from "./profiles.ts";
import * as projects from "./projects.ts";
import * as store from "./store.ts";
import { closest } from "./suggest.ts";
import { table, type Cell, type Column, type Paint } from "./table.ts";
import * as timer from "./timer.ts";
import { endAfter, endAt, sayWhen, stamp, toMinute } from "./times.ts";
import { canonicalIp, destination, hostProblem, isLoopback, requireComment, requireHost, requireIp, sameIp } from "./validate.ts";
import { draw, type Row } from "./view.ts";

const HELP = `hostedit: edit this computer's hosts file safely
"hed" and "hst" are shorter names for the same command.

Usage
  hostedit                           Look through the entries and turn them on or off (in a terminal)
  hostedit list [text]               Show the entries, or those containing text
  hostedit add <ip> <host>...        Add names; refuses if one points elsewhere
  hostedit set <ip> <entry>...       Point entries at an address; a new host is added
  hostedit remove <entry>...         Delete entries
  hostedit disable <entry>...        Comment entries out
  hostedit enable <entry>...         Bring disabled entries back
  hostedit note <entry> <text>       Put a note on an entry; --clear takes it off
  hostedit alias <entry> <alias>     Give an entry a short name of its own; --clear takes it off
  hostedit use <profile>             Turn a profile on and the others off (--none: all off)
  hostedit profile list              Show the profiles
  hostedit profile show <name>       Show the entries in one
  hostedit profile move <name> <entry>...
                                     Move entries you already have into a profile
  hostedit profile delete <name>     Delete a profile and its entries
  hostedit apply [folder]            Use the entries in a project's .hostedit file (from this
                                     folder or one above it), after showing them and asking
  hostedit unapply [project]         Take a project's entries out again
  hostedit export <profile> [project]
                                     Make a .hostedit file here from a profile
  hostedit check                     Look for broken, repeated or clashing lines
  hostedit doctor <entry>            Find out why a name doesn't go where you expect
  hostedit backups                   List the automatic backups
  hostedit restore [backup]          Put a backup back (the newest by default)
  hostedit path                      Print where the hosts file is
  hostedit completion <shell>        Print a script that completes commands and names
                                     (bash, zsh, fish, powershell)

An <entry> is a host, an alias, or a whole note in quotes. A host means that name alone.
An alias or a note means everything on its line, and a note has to match exactly one entry.

Options
  -n, --dry-run        Show the change without making it
  -e, --elevate        Ask for administrator rights if they are needed
                       (HOSTEDIT_ELEVATE=1 always does, and =0 never offers to)
  -c, --note <text>    Note to put after the entry (add, set); --comment works too
      --alias <alias>  Alias to give the entry (add)
      --for <time>     Turn the entry off by itself after 30m, 2h, 7d or 2w (add, set, enable)
      --until <date>   Or at a date, such as 2027-01-15 or "2027-01-15 18:00"; "never" takes
                       the end off again (add, set, enable)
      --clear          Take the note or alias off (note, alias)
      --ip <ip>        Only the entry with this address (remove, disable, enable, note, alias)
  -p, --profile <name> Work on the entries in a profile; "none" means those in no profile
                       (add, set, remove, disable, enable, note, alias). "add" makes it if needed
  -y, --yes            Don't ask first, for scripts (apply)
      --allow-public   With --yes, also accept addresses on the internet (apply)
      --check          Change nothing; exit 1 if the entries aren't up to date (apply)
  -a, --all            Delete disabled entries too (remove)
      --active         Leave out disabled entries (list)
      --force          Allow changes to localhost and this computer's own name;
                       replace a .hostedit file that is there already (export)
      --json           Machine-readable output, for errors too
  -f, --file <path>    Work on another file
  -h, --help           Show this help
  -v, --version        Show the version

"list" and "backups" draw a table in a terminal and print plain lines when piped.
Every change is backed up next to the hosts file first.
Exit codes: 0 done, 1 failed or problems found, 2 wrong usage, 3 no permission, 4 file changed meanwhile,
5 changed, but nothing will turn the entry off when its time is up
`;

const OPTIONS = {
  "dry-run": { type: "boolean", short: "n" },
  elevate: { type: "boolean", short: "e" },
  comment: { type: "string", short: "c" },
  note: { type: "string" },
  alias: { type: "string" },
  clear: { type: "boolean" },
  for: { type: "string" },
  until: { type: "string" },
  ip: { type: "string" },
  profile: { type: "string", short: "p" },
  none: { type: "boolean" },
  yes: { type: "boolean", short: "y" },
  "allow-public": { type: "boolean" },
  check: { type: "boolean" },
  all: { type: "boolean", short: "a" },
  active: { type: "boolean" },
  force: { type: "boolean" },
  json: { type: "boolean" },
  file: { type: "string", short: "f" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  // Set by hostedit itself when it runs again with administrator rights.
  expect: { type: "string" },
  result: { type: "string" },
  now: { type: "string" },
} as const;

type Option = keyof typeof OPTIONS;
const WRITE: Option[] = ["dry-run", "elevate", "json", "file", "expect", "result", "now"];
const COMMANDS: Record<string, Option[]> = {
  list: ["active", "json", "file"],
  add: [...WRITE, "comment", "note", "alias", "for", "until", "profile", "force"],
  set: [...WRITE, "comment", "note", "for", "until", "profile", "force"],
  remove: [...WRITE, "ip", "profile", "all", "force"],
  disable: [...WRITE, "ip", "profile", "force"],
  enable: [...WRITE, "for", "until", "ip", "profile", "force"],
  note: [...WRITE, "comment", "note", "clear", "ip", "profile"],
  alias: [...WRITE, "clear", "ip", "profile"],
  use: [...WRITE, "none", "force"],
  profile: [...WRITE, "ip", "force"],
  apply: [...WRITE, "yes", "allow-public", "check"],
  unapply: WRITE,
  export: ["dry-run", "json", "file", "force"],
  check: ["json", "file"],
  doctor: ["json", "file"],
  backups: ["json", "file"],
  restore: WRITE,
  path: ["json", "file"],
  completion: [],
};
const PROFILE_ACTIONS = ["list", "show", "move", "delete"];
const ALIASES: Record<string, string> = { ls: "list", rm: "remove" };

const PROTECTED = new Set(["localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback", "broadcasthost", hostname().toLowerCase()]);

/** What Node has to be told to run. The standalone program is Node and script in one. */
const SCRIPT = isSea() ? [] : [fileURLToPath(import.meta.url)];

const CODES = { bold: 1, dim: 2, italic: 3, red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36 };
function paint(style: Parameters<Paint>[0], text: string): string {
  if (!process.stdout.isTTY || process.env["NO_COLOR"]) return text;
  // A background has to be set again after each style that ends inside it.
  if (style === "selected") return `\x1b[48;5;236m${text.replaceAll("\x1b[0m", "\x1b[0m\x1b[48;5;236m")}\x1b[0m`;
  return `\x1b[${CODES[style]}m${text}\x1b[0m`;
}
const out = (text: string): void => void process.stdout.write(`${text}\n`);
const usage = (message: string, help: Help = {}): CliError => new CliError(message, EXIT.usage, help);
const incomplete = (command: string, needs: string): CliError => usage(`"hostedit ${command}" needs ${needs}.`, { incomplete: true });

/** The typed command with a word it may have meant instead. */
function instead(typed: string | undefined, words: string[], prefix = ""): Help {
  const guess = typed === undefined ? null : closest(typed, words);
  return { tries: guess ? [{ swap: [prefix + typed, prefix + guess] }] : [] };
}

const json = (value: unknown): void => out(JSON.stringify(value, null, 2));

/** The options of the command that was typed, or all of them when that isn't clear. */
function optionsOf(argv: string[]): string[] {
  const typed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: false }).positionals[0] ?? "";
  const command = ALIASES[typed] ?? typed;
  return Object.hasOwn(COMMANDS, command) ? [...COMMANDS[command]!, "help"] : Object.keys(OPTIONS);
}

function parseCommandLine(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (e) {
    const message = (e as Error).message.split(". ")[0]!;
    const typed = /^Unknown option '--([^']+)'/.exec(message)?.[1];
    throw usage(message.replace(/\.?$/, "."), instead(typed, optionsOf(argv).filter((o) => !INTERNAL.includes(o)), "--"));
  }
}

type Values = ReturnType<typeof parseCommandLine>["values"];

function guard(names: string[], values: Values, action: string): void {
  const name = names.find((n) => PROTECTED.has(n));
  if (name && !values.force) {
    throw new CliError(`${name} is a name this computer relies on, so hostedit won't ${action} it unless you add --force.`);
  }
}

/** Refuses when switching entries as a group would change where a name this computer relies on goes. */
function guardGroup(before: Doc, after: Doc, values: Values): Doc {
  const goes = (doc: Doc, name: string): string[] =>
    [...new Set(doc.lines.filter((l) => l.kind === "entry" && l.hosts.some((h) => h.toLowerCase() === name)).map((l) => canonicalIp(l.ip)))].sort();
  for (const name of PROTECTED) {
    const now = goes(after, name);
    if (goes(before, name).join() !== now.join() && (now.length === 0 || !now.every(isLoopback))) guard([name], values, "change");
  }
  return after;
}

function aliasFor(value: string): string {
  const alias = entries.requireAlias(value);
  if (PROTECTED.has(alias)) throw new CliError(`${alias} is a name this computer relies on, so it can't be an alias.`, EXIT.usage);
  return alias;
}

const usingProfile = (name: string): string => `Turn it on: hostedit use ${name}`;

/** What to know about a change that was made to a profile that is off. */
function notInEffect(command: string, args: string[], profile: string | undefined, after: Doc): string | null {
  const words = command === "add" || command === "set" ? args.slice(1) : command === "profile" && args[0] === "move" ? args.slice(2) : [];
  const named = command === "profile" ? args[1] : profile;
  const target = profiles.scan(after).profiles.find((p) => p.name === named?.toLowerCase());
  if (words.length > 0 && target && !target.on) return `Profile ${target.name} is off, so this isn't in effect yet. ${usingProfile(target.name)}`;
  const owner = profiles.owners(after);
  for (const word of words) {
    const at = entries.search(after, word)?.lines ?? [];
    if (at.length === 0 || at.some((i) => after.lines[i]!.kind === "entry")) continue;
    const off = at.map((i) => owner[i]).find((p) => p && !p.on);
    if (off) return `Profile ${off.name} is off, so ${word} isn't in effect yet. ${usingProfile(off.name)}`;
    if (command === "set") return `${word} is disabled, so this isn't in effect yet. Turn it on: hostedit enable ${/\s/.test(word) ? `"${word}"` : word}`;
  }
  return null;
}

/** When the entry should end: undefined when that wasn't asked, and null for never. */
function endOf(values: Values): Date | null | undefined {
  if (values.for !== undefined && values.until !== undefined) throw usage("Use --for or --until, not both.");
  if (values.for !== undefined) return endAfter(values.for, startedNow(values));
  return values.until === undefined ? undefined : endAt(values.until, startedNow(values));
}

let started: Date | null = null;
/** The time that goes with a change. The run with administrator rights is given it, so that it makes the very same one. */
function startedNow(values: Values): Date {
  started ??= toMinute(values.now === undefined ? new Date() : new Date(values.now));
  if (Number.isNaN(started.getTime())) throw usage("--now has to be a time.");
  return started;
}

/** Applies an edit for each word: to every entry with that host, or to the one line that has the alias or note. */
function each(words: string[], where: entries.Where, byHost: (doc: Doc, host: string) => Doc, byLine: (doc: Doc, at: number, word: string) => Doc): (doc: Doc) => Doc {
  if (words.some((w) => w.trim() === "")) throw usage("An entry can't be empty. Give its host, alias or note.");
  return (doc) =>
    [...new Set(words)].reduce((d, word) => {
      const at = entries.pick(d, word, where);
      return at === null ? byHost(d, word.toLowerCase()) : byLine(d, at, word);
    }, doc);
}

/** Turns the arguments into one function from the current file to the new one. */
function planner(command: string, args: string[], values: Values): (doc: Doc) => Doc {
  if (command === "use") {
    if ((args.length === 1) === (values.none ?? false)) throw incomplete("use", "one profile, or --none");
    const name = values.none ? null : profiles.requireProfile(args[0]!);
    return (doc) => guardGroup(doc, profiles.use(doc, name), values);
  }
  if (command === "unapply") {
    const given = args[0] === undefined ? null : projects.requireProject(args[0]);
    const file = given === null ? nearestProject() : null;
    if (given === null && file === null) throw incomplete("unapply", "a project, unless you're in its folder");
    const name = given ?? readProject(file!).name;
    args[0] = name;
    return (doc) => {
      // Asked by name, a project that isn't there is likely a typo. In its folder, it's just not applied.
      if (given === null && !projects.scan(doc).projects.some((p) => p.name === name)) return doc;
      return guardGroup(doc, projects.drop(doc, name), values);
    };
  }
  if (command === "profile") {
    const [action, given, ...names] = args;
    if (values.ip !== undefined && action !== "move") throw usage(`"hostedit profile ${action}" has no --ip option.`);
    if (action === "delete" && given && names.length === 0) {
      const name = profiles.requireProfile(given);
      return (doc) => guardGroup(doc, profiles.drop(doc, name), values);
    }
    if (action !== "move" || !given || names.length === 0) throw incomplete(`profile ${action}`, action === "move" ? "a profile and at least one entry" : "one profile");
    const name = profiles.requireProfile(given);
    const ip = values.ip === undefined ? undefined : requireIp(values.ip);
    const plan = each(names, { ip }, (d, host) => profiles.move(d, name, { host, ip }), (d, at) => profiles.move(d, name, at));
    return (doc) => guardGroup(doc, plan(doc), values);
  }
  const until = endOf(values);
  if (until) guard(args.map((a) => a.toLowerCase()), values, "set an end time for");
  /** Sets the end where a change was made, for a whole line or for one of its hosts. */
  const endLine = (doc: Doc, at: number): Doc => {
    if (until === undefined) return doc;
    if (until) guard(doc.lines[at]!.hosts.map((h) => h.toLowerCase()), values, "set an end time for");
    return entries.expire(doc, at, until);
  };
  const endHost = (doc: Doc, s: document.Selector): Doc => (until === undefined ? doc : document.expire(doc, s, until));
  const profile = values.profile === undefined || values.profile.toLowerCase() === profiles.NONE ? values.profile?.toLowerCase() : profiles.requireProfile(values.profile);
  if (command === "add" || command === "set") {
    const [address, ...names] = args;
    if (!address || names.length === 0) throw incomplete(command, `an address and at least one ${command === "add" ? "host" : "entry"}`);
    if (names.length === 1 && !hostProblem(address)) throw usage("The address goes first.", { tries: [{ run: [command, names[0]!, address] }] });
    const ip = requireIp(address);
    const comment = document.requireNote(requireComment(values.comment ?? ""));
    const elsewhere = (hosts: readonly string[]): void => {
      if (!isLoopback(ip)) guard(hosts.map((h) => h.toLowerCase()), values, "point elsewhere with");
    };
    elsewhere(names);
    if (command === "set") {
      const byHost = (d: Doc, host: string): Doc => profiles.edit(d, { host }, { profile, adds: true }, (part) => endHost(document.set(part, ip, host, comment), { host, ip }));
      return each(names, { profile }, byHost, (d, at) => {
        elsewhere(d.lines[at]!.hosts);
        return endLine(entries.set(d, at, ip, comment), at);
      });
    }
    const hosts = names.map(requireHost);
    const alias = values.alias === undefined ? null : aliasFor(values.alias);
    if (alias !== null && hosts.length > 1) throw usage("An alias belongs to one entry, so add these one at a time.");
    const named = profile === profiles.NONE ? undefined : profile;
    return (doc) =>
      hosts.reduce((d, host) => {
        entries.refuseAlias(d, ip, host);
        // Without a profile, "add" looks at the whole file: a name that is in use anywhere is in use.
        const next = named === undefined ? profiles.addOutside(d, ip, host, comment) : profiles.add(d, named, ip, host, comment);
        if (alias === null && until === undefined) return next;
        const owner = profiles.owners(next);
        const at = next.lines.findIndex((l, i) => (named === undefined ? l.kind === "entry" : owner[i]?.name === named) && l.hosts.some((h) => h.toLowerCase() === host) && sameIp(l.ip, ip));
        const line = next.lines[at]!;
        const labelled = alias === null ? next : entries.setAlias(next, at, alias);
        if (until === undefined) return labelled;
        if (line.hosts.length === 1) return endLine(labelled, at);
        // It was there already, on a line with other names, which keep going.
        const own = document.expire({ bom: "", lines: [labelled.lines[at]!] }, { host }, until).lines;
        return document.terminated(labelled, [...labelled.lines.slice(0, at), ...own, ...labelled.lines.slice(at + 1)]);
      }, doc);
  }
  const ip = values.ip === undefined ? undefined : requireIp(values.ip);
  const where = { ip, profile };
  if (command === "alias") {
    const [word, given, ...more] = args;
    if (!word?.trim() || more.length > 0 || (given === undefined) === !values.clear) throw incomplete("alias", "an entry and one alias, or an entry and --clear");
    if (given?.includes(".") && !hostProblem(given) && !word.includes(".")) throw usage("The entry goes first.", { tries: [{ run: ["alias", given, word] }] });
    const alias = given === undefined ? null : aliasFor(given);
    return (doc) => entries.setAlias(doc, entries.one(doc, word, where), alias);
  }
  if (command === "note") {
    const [name, ...words] = args;
    const given = words.length > 0 ? words.join(" ") : values.comment;
    if (!name || (given === undefined) === !values.clear) throw incomplete("note", "an entry and a note, or an entry and --clear");
    if (words.length > 0 && values.comment !== undefined) throw usage("Give the note once, either after the name or as an option.");
    const text = document.requireNote(requireComment(given ?? ""));
    if (!text && !values.clear) throw usage("That note is empty. --clear takes a note off.", { tries: [{ run: ["note", name], with: ["--clear"] }] });
    // The rerun with administrator rights gets the note as an option, so one that starts with a dash is safe.
    values.comment = values.clear ? undefined : text;
    args.length = 1;
    const byHost = (d: Doc, host: string): Doc => profiles.edit(d, { host, ip }, { profile }, (part) => document.note(part, { host, ip }, text));
    return each([name], where, byHost, (d, at) => entries.note(d, at, text));
  }
  if (args.length === 0) throw incomplete(command, "at least one entry");
  if (command !== "enable") guard(args.map((a) => a.toLowerCase()), values, command);
  return each(
    args,
    where,
    (d, host) => {
      const s = { host, ip };
      if (command === "remove") return profiles.edit(d, s, { profile }, (part) => document.remove(part, s, values.all));
      if (command === "disable") return profiles.edit(d, s, { profile, whenOff: () => d }, (part) => document.disable(part, s));
      const whenOff = (p: profiles.Profile): never => {
        throw new CliError(`${host} is in profile ${p.name}, which is off.`, EXIT.failed, { tries: [{ run: ["use", p.name] }] });
      };
      return profiles.edit(d, s, { profile, whenOff }, (part) => endHost(document.enable(part, s), s));
    },
    (d, at, word) => {
      if (command === "enable") return endLine(entries.enable(d, at), at);
      guard(d.lines[at]!.hosts.map((h) => h.toLowerCase()), values, command);
      return command === "remove" ? entries.remove(d, at, word, values.all) : entries.disable(d, at);
    },
  );
}

const isProtected = (host: string): boolean => PROTECTED.has(host);

/** The nearest project file: in this folder, or one above it up to the top of the repository or the home folder. */
function nearestProject(): string | null {
  for (let folder = process.cwd(); ; folder = dirname(folder)) {
    const file = join(folder, projects.FILE);
    if (existsSync(file)) {
      // In a shared place such as /tmp, anyone can leave a file for others to run into.
      const users = [0, process.getuid?.(), Number(process.env["SUDO_UID"])];
      if (folder !== process.cwd() && process.getuid && !users.includes(statSync(file).uid)) {
        throw new CliError(`${file} belongs to another user, so it isn't used unless you name it.`, EXIT.failed, { tip: `If you trust it, run: hostedit apply ${folder}` });
      }
      return file;
    }
    if (existsSync(join(folder, ".git")) || folder === homedir() || folder === dirname(folder)) return null;
  }
}

function projectFile(given: string | undefined): string {
  if (given !== undefined) {
    const path = resolve(given);
    if (!existsSync(path)) throw new CliError(`There is no ${path}`);
    const file = statSync(path).isDirectory() ? join(path, projects.FILE) : path;
    if (!existsSync(file)) throw new CliError(`There is no ${projects.FILE} file in ${path}`);
    return file;
  }
  const found = nearestProject();
  if (!found) throw new CliError(`There is no ${projects.FILE} file in this folder or the project around it.`, EXIT.failed, { tip: "To make one from a profile, run: hostedit export <profile>" });
  return found;
}

function readProject(file: string): projects.Project {
  // Not a pipe or a device, which could keep this waiting forever.
  if (!statSync(file).isFile()) throw new CliError(`${file} isn't a file.`);
  return projects.read(readFileSync(file), isProtected);
}

async function applyProject(path: string, given: string | undefined, values: Values): Promise<number> {
  if (values.check && (values.yes || values["dry-run"] || values.elevate)) throw usage("--check changes nothing, so it goes without --yes, --dry-run and --elevate.");
  const source = projectFile(given);
  // Read once. What's shown, agreed to and written all come from this.
  const project = readProject(source);
  let last: projects.Applied | null = null;
  const plan = (doc: Doc): Doc => stamp(doc, (last = projects.apply(doc, project)).doc, startedNow(values));

  if (values.check) {
    const before = document.parse(store.read(path));
    const rows = document.diff(before, plan(before)).map((row) => ({ ...row, text: document.printable(row.text) }));
    if (values.json) json({ ok: true, project: project.name, source, applied: rows.length === 0, diff: rows });
    else if (rows.length === 0) out(`Project ${project.name} is up to date.`);
    else {
      out(`Project ${project.name} isn't up to date. "hostedit apply" would make this change:`);
      showDiff(rows);
    }
    return rows.length === 0 ? EXIT.ok : EXIT.failed;
  }

  const approve = async (rows: document.DiffRow[] | null): Promise<boolean> => {
    const { exposed } = last!;
    const list = exposed.map((e) => `\n  ${e}`).join("");
    if (values.yes) {
      if (exposed.length === 0 || values["allow-public"]) return false;
      throw new CliError(`This project sends names to addresses on the internet:${list}\nNothing was changed.`, EXIT.failed, {
        tip: "Whoever runs those addresses would get what you send to these names. If that's right, look at it with\n\"hostedit apply\" and answer yes. A script can add --allow-public.",
      });
    }
    if (!someoneThere(values)) {
      throw new CliError("\"apply\" shows the change and asks first, but nobody is here to answer.\nNothing was changed.", EXIT.failed, { tries: [{ with: ["--yes"] }], tip: "--yes agrees without looking, so use it only for projects you trust." });
    }
    out(`Project ${paint("bold", project.name)}, from ${source}\n`);
    // All of it, however long: this is what someone says yes to.
    for (const row of rows ?? []) out(paint(row.sign === "+" ? "green" : "red", `  ${row.sign} ${row.text}`));
    if (exposed.length > 0) out(`\n${paint("yellow", "▲ These go to addresses on the internet. Whoever runs those gets what you send to these names:")}${list}`);
    if (!(await confirm("\nMake this change?", exposed.length === 0))) throw new CliError("Nothing was changed.");
    return true;
  };
  const hint = (): string | null => {
    const { present, taken } = last!;
    const said = [
      ...(present.length > 0 ? [`Left out, as the hosts file has ${present.length > 1 ? "them" : "it"} already: ${present.slice(0, 5).join(", ")}${present.length > 5 ? ` and ${present.length - 5} more` : ""}.`] : []),
      ...(taken.length > 0 ? [`You use ${taken.join(", ")} for something else, so the project's entries go without ${taken.length > 1 ? "those aliases" : "that alias"}.`] : []),
    ];
    return said.join(" ") || null;
  };
  // Only used after a yes, to all of it. The real path, as an administrator on Windows doesn't see the same mapped drives.
  const rerun = (): string[] => ["--yes", ...(last!.exposed.length > 0 ? ["--allow-public"] : []), "--", "apply", realpathSync.native(source)];
  await change(path, (before) => document.serialize(plan(document.parse(before))), values, rerun, { hint, approve });
  return EXIT.ok;
}

/** What the live view runs again with administrator rights. The line numbers are safe, as --expect says which file they're from. */
const SWITCH = "__switch";

function switched(doc: Doc, lines: readonly string[], now: Date): Doc {
  const after = lines.reduce((d, word) => {
    const m = /^([+-])(\d{1,7})$/.exec(word);
    if (!m) throw usage(`"${word}" isn't a line to switch.`);
    return live.flip(d, Number(m[2]), m[1] === "+", isProtected);
  }, doc);
  return stamp(doc, after, now);
}

/** Shows the entries and lets them be switched with the keyboard. What was switched then goes the usual way. */
async function liveView(values: Values): Promise<number> {
  const stray = (Object.keys(values) as Option[]).find((o) => !["file", "elevate", "dry-run"].includes(o));
  if (stray) throw usage(`"hostedit" on its own has no --${stray} option.`);
  const path = values.file === undefined ? platform.defaultHostsPath() : resolve(values.file);
  const bytes = store.read(path);
  const doc = document.parse(bytes);
  let state = live.start(doc, listed(doc).map(shownRow));
  const { stdin, stdout } = process;
  const size = (): { width: number; height: number } => ({ width: stdout.columns || 80, height: stdout.rows || 24 });
  const show = (): void => void stdout.write(`\x1b[H${live.screen(state, path, size(), new Date(), paint).map((l) => `${l}\x1b[K`).join("\r\n")}\x1b[J`);
  // The other screen, without a cursor or wrapping, and back to how it was whatever happens.
  const leave = (): void => {
    stdin.setRawMode(false);
    stdout.write("\x1b[?7h\x1b[?25h\x1b[?1049l");
  };
  const ended = (): void => {
    leave();
    process.exit(EXIT.failed);
  };
  await new Promise<void>((resolveView, reject) => {
    const stop = (error?: unknown): void => {
      stdin.off("keypress", onKey);
      stdin.off("end", onEnd);
      stdout.off("resize", show);
      process.off("SIGTERM", ended);
      process.off("SIGHUP", ended);
      stdin.pause();
      leave();
      if (error) reject(error);
      else resolveView();
    };
    const onEnd = (): void => {
      state = { ...state, done: "quit" };
      stop();
    };
    const onKey = (text: string | undefined, key: { name?: string; ctrl?: boolean; meta?: boolean }): void => {
      try {
        state = live.press(state, { ...key, text }, Math.max(1, size().height - 8), isProtected);
        if (state.done) stop();
        else show();
      } catch (e) {
        stop(e);
      }
    };
    emitKeypressEvents(stdin);
    stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l");
    stdin.setRawMode(true);
    stdin.on("keypress", onKey);
    stdin.on("end", onEnd);
    stdout.on("resize", show);
    process.on("SIGTERM", ended);
    process.on("SIGHUP", ended);
    stdin.resume();
    show();
  });
  const words = live.switches(state);
  if (state.done !== "save" || words.length === 0) return EXIT.ok;
  const plan = (before: Buffer): Buffer => {
    // The switches are for the lines that were on the screen.
    if (!before.equals(bytes)) throw new ChangedError(path);
    return document.serialize(switched(doc, words, startedNow(values)));
  };
  const approve = async (rows: document.DiffRow[] | null): Promise<boolean> => {
    showDiff(rows);
    if (!(await confirm("\nMake this change?"))) throw new CliError("Nothing was changed.");
    return true;
  };
  await change(path, plan, values, () => ["--", SWITCH, ...words], { approve });
  return EXIT.ok;
}

/** Writes a project file from a profile. It never touches the hosts file. */
function exportProfile(path: string, args: string[], values: Values): void {
  if (args[0] === undefined) throw incomplete("export", "a profile");
  const doc = document.parse(store.read(path));
  const profile = profiles.find(doc, profiles.requireProfile(args[0]));
  const name = projects.requireProject(args[1] ?? profile.name);
  const lines = doc.lines.slice(profile.start + 1, profile.end).filter((l) => l.kind === "entry" || l.kind === "disabled");
  if (lines.length === 0) throw new CliError(`Profile ${profile.name} is empty.`);
  const text = projects.write(name, lines);
  // The same rules as for the people who will use it, so they won't be refused what this made.
  projects.read(Buffer.from(text), isProtected);
  const file = resolve(projects.FILE);
  if (!values["dry-run"]) {
    try {
      writeFileSync(file, text, { flag: values.force ? "w" : "wx" });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      throw new CliError(`There is already a ${projects.FILE} file here. --force replaces it.`, EXIT.failed, { tries: [{ with: ["--force"] }] });
    }
  }
  if (values.json) return json({ ok: true, project: name, path: file, entries: lines.length, dryRun: values["dry-run"] ?? false });
  out(values["dry-run"] ? `Dry run, ${file} would be:\n` : `Made ${file}\n`);
  for (const line of text.trimEnd().split("\n")) out(`  ${line}`);
  if (!values["dry-run"]) out("\nCommit it with the project. Others then run: hostedit apply");
}

/** The lines that change, or null when a damaged file is replaced and there are none to compare. */
function changedLines(before: Buffer, after: Buffer): document.DiffRow[] | null {
  try {
    return document.diff(document.parse(before), document.parse(after)).map((row) => ({ ...row, text: document.printable(row.text) }));
  } catch {
    return null;
  }
}

/** A few changed lines, for an error. */
function summary(rows: document.DiffRow[] | null): string[] {
  const shown = (rows ?? []).slice(0, 10).map((row) => `${row.sign} ${row.text}`);
  return rows && rows.length > 10 ? [...shown, `and ${rows.length - 10} more lines`] : shown;
}

function showDiff(rows: document.DiffRow[] | null): void {
  if (rows === null) return out("  (the whole file is replaced)");
  if (rows.length === 0) out("  (only line endings differ)");
  for (const row of rows.slice(0, 40)) out(paint(row.sign === "+" ? "green" : "red", `  ${row.sign} ${row.text}`));
  if (rows.length > 40) out(`  and ${rows.length - 40} more lines`);
}

const WSL_NOTE = "WSL rebuilds this file when it restarts, unless generateHosts=false is set in /etc/wsl.conf.";

/** Asks a yes or no question. Enter means yes unless told otherwise, and closing it in any way means no. */
function confirm(question: string, enter = true): Promise<boolean> {
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    let answer: string | null = null;
    rl.on("SIGINT", () => rl.close());
    rl.on("close", () => {
      if (answer === null) process.stderr.write("\n");
      done(answer !== null && (answer.trim() === "" ? enter : /^\s*(y|yes)\s*$/i.test(answer)));
    });
    rl.question(`${question} ${enter ? "[Y/n]" : "[y/N]"} `, (typed) => {
      answer = typed;
      rl.close();
    });
  });
}

/** Whether a person is there to answer. */
const someoneThere = (values: Values): boolean =>
  !values.json && values.expect === undefined && Boolean(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY);

/** Whether to offer administrator rights: not to someone who has them, or doesn't want the question. */
const mayOffer = (values: Values): boolean => someoneThere(values) && process.env["HOSTEDIT_ELEVATE"] !== "0" && process.getuid?.() !== 0;

/** Lays an error out for the person at the terminal, or in plain lines for a program. */
function showError(e: Explained, asJson = false): void {
  const lines = lay(e, process.stderr.isTTY && !asJson, (style, text) => (process.env["NO_COLOR"] ? text : `\x1b[${CODES[style]}m${text}\x1b[0m`));
  process.stderr.write(`${lines.join("\n")}\n`);
}

/** Makes the change, or shows it, and says what happened. */
/** Why an end time is only shown here and not acted on. */
function noTimer(path: string): string | null {
  if (path !== platform.defaultHostsPath()) return "This isn't the hosts file the computer uses, so the entry isn't turned off by itself.";
  const reason = timer.unavailable();
  return reason && `The entry won't be turned off by itself, as ${reason}. "hostedit list" shows when its time is up.`;
}

/** The end times in a file. One too damaged to read has none. */
function endsIn(bytes: Buffer): Date[] {
  try {
    return timer.deadlines(document.parse(bytes));
  } catch {
    return [];
  }
}

type More = {
  /** The backup being put back. */
  restored?: string;
  /** What to know about the change once it's made. */
  hint?: (after: Doc) => string | null;
  /** Shows the change and gets a yes before it's made, or throws. True when a person said it. */
  approve?: (rows: document.DiffRow[] | null) => Promise<boolean>;
};

async function change(path: string, plan: (before: Buffer) => Buffer, values: Values, rerun: () => string[], more: More = {}): Promise<void> {
  const restored = more.restored ?? null;
  let approved: { change: string; inPerson: boolean } | null = null;
  for (let attempt = 1; ; attempt++) {
    const before = store.read(path);
    if (values.expect !== undefined && store.sha256(before) !== values.expect) throw new ChangedError(path);
    const after = plan(before);
    // What a person agreed to is what gets written, or nothing is.
    if (values.result !== undefined && store.sha256(after) !== values.result) throw new ChangedError(path);
    const same = after.equals(before);
    const wsl = /^# This file was automatically generated by WSL/m.test(after.toString("latin1")) && !values["dry-run"] && !same;
    const note = [...(wsl ? [WSL_NOTE] : []), restored === null ? (more.hint?.(document.parse(after)) ?? null) : null].filter((n) => n !== null).join(" ") || null;
    const rows = same ? [] : changedLines(before, after);
    const result = (changed: boolean, backup: string | null): void =>
      json({ ok: true, changed, dryRun: values["dry-run"] ?? false, path, restored, backup, diff: rows, note });
    const report = (title: string): void => {
      if (values.json) return;
      out(title);
      if (!approved?.inPerson) showDiff(rows);
    };
    const finish = (text: string): void => {
      out(text);
      if (note) out(`Note: ${note}`);
    };
    if (same) return values.json ? result(false, null) : finish("Nothing to change, it's already that way.");
    if (values["dry-run"]) {
      if (values.json) return result(false, null);
      report(`Dry run, nothing was written to ${path}`);
      if (note) out(`Note: ${note}`);
      return;
    }
    platform.assertNotReadOnly(path);
    const retime = path === platform.defaultHostsPath() && timer.unavailable() === null && endsIn(after).join() !== endsIn(before).join();
    if (more.approve && approved?.change !== JSON.stringify(rows)) {
      approved = null;
      approved = { change: JSON.stringify(rows), inPerson: await more.approve(rows) };
    }

    let backup: store.Backup | undefined;
    try {
      if (retime && !timer.hasRights()) throw new PermissionError("Setting when an entry ends needs administrator rights");
      backup = store.commit(path, before, after);
    } catch (e) {
      // Each try is lost only to a change someone else completed, so this ends once they are done.
      if (e instanceof ChangedError && values.expect === undefined && attempt < 100) continue;
      if (!(e instanceof PermissionError)) throw e;
      const elevate = values.elevate || (process.env["HOSTEDIT_ELEVATE"] === "1" && values.expect === undefined) || (approved?.inPerson && mayOffer(values));
      if (elevate) report(`Asking for administrator rights to change ${path}`);
      else {
        const refused = { tries: [{ with: ["-e"] }], tip: platform.permissionHint() };
        if (!mayOffer(values)) throw new PermissionError(`${e.message}\nNothing was changed.`, { ...refused, change: summary(rows) });
        showError({ message: e.message, change: summary(rows), suggestions: [] });
        if (!(await confirm("\nRun it with administrator rights now?"))) throw new PermissionError("Nothing was changed.", refused);
      }
      platform.runElevated(process.execPath, [...SCRIPT, "--file", path, "--expect", store.sha256(before), "--result", store.sha256(after), "--now", startedNow(values).toISOString(), ...rerun()]);
      if (!store.read(path).equals(after)) throw new CliError(`${path} doesn't hold the expected content. Run "hostedit check" and "hostedit backups".`);
      const saved = store.backups(path)[0]?.name ?? null;
      return values.json ? result(true, saved) : finish(`Done. Backup: ${saved ?? "not found"}`);
    }
    let failed: unknown = null;
    if (retime) {
      try {
        // From the file as it is by then, and with the lock, so that a timer at work can't take the new one away.
        store.withLock(path, () => timer.sync(timer.deadlines(document.parse(store.read(path))), new Date()));
      } catch (e) {
        failed = e;
      }
    }
    if (values.expect === undefined && !failed) {
      if (values.json) return result(true, backup.name);
      report(`Changed ${path}`);
      return finish(`Backup: ${backup.name}`);
    }
    if (failed) throw failed;
    return;
  }
}

function pickBackup(path: string, wanted: string | undefined): store.Backup {
  const all = store.backups(path);
  if (all.length === 0) throw new CliError(`There are no hostedit backups of ${path}`);
  if (wanted === undefined) return all[0]!;
  const found = all.find((b) => b.name === wanted) ?? (/^\d{1,3}$/.test(wanted) ? all[Number(wanted) - 1] : undefined);
  if (!found) throw new CliError(`There is no backup "${wanted}". Run "hostedit backups" to see them.`);
  return found;
}

/** A table in a terminal wide enough for one, and plain lines everywhere else. */
function show(columns: Column[], rows: Cell[][], plain: () => string[]): void {
  const drawn = process.stdout.isTTY ? table(columns, [{ rows }], process.stdout.columns || 80, paint) : null;
  for (const line of drawn?.lines ?? plain()) out(line);
}

const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;

function ago(when: Date): string {
  const minutes = Math.round((Date.now() - when.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;
  if (minutes < 48 * 60) return `${plural(Math.round(minutes / 60), "hour")} ago`;
  return `${plural(Math.round(minutes / 1440), "day")} ago`;
}

/** Everything wrong with the file, in the order of its lines. */
/** Entries that should have been turned off by now, but weren't. */
function overdue(doc: Doc, now: Date): document.Issue[] {
  return doc.lines.flatMap((l, i) => {
    const { until } = document.timesOf(l);
    if (l.kind !== "entry" || !until || until > now) return [];
    const host = document.printable(l.hosts[0]!);
    return [{ line: i + 1, message: `${host} should have ended ${sayWhen(until, now)}. Turn it off: hostedit disable ${host}` }];
  });
}

const problems = (doc: Doc): document.Issue[] => [...document.check(doc), ...profiles.scan(doc).issues, ...projects.scan(doc).issues, ...entries.check(doc)].sort((a, b) => a.line - b.line);

function listProfiles(path: string, values: Values): void {
  const { profiles: all, issues } = profiles.scan(document.parse(store.read(path)));
  const rows = all.map((p) => ({ name: p.name, status: p.on ? "on" : "off", entries: p.entries }));
  if (values.json) return json(rows);
  if (rows.length === 0) out("There are no profiles yet. Make one with: hostedit add 127.0.0.1 api.test --profile local");
  else {
    const cells = rows.map((r): Cell[] => [
      { text: r.status === "on" ? "● on" : "○ off", paint: (t) => paint(r.status === "on" ? "green" : "dim", t) },
      { text: r.name, paint: (t) => paint("bold", t) },
      { text: String(r.entries) },
    ]);
    show([{ title: "Status" }, { title: "Profile", min: 10 }, { title: "Entries" }], cells, () => rows.map((r) => `${r.status.padEnd(3)}  ${r.name}  (${plural(r.entries, "entry", "entries")})`));
    if (process.stdout.isTTY) out(paint("dim", "Switch with: hostedit use <profile>"));
  }
  for (const i of issues) process.stderr.write(`line ${i.line}: ${i.message}\n`);
}

type Listed = Pick<Row, "status" | "ip" | "hosts" | "pointsTo" | "alias" | "profile" | "project"> & { line: number; comment: string; startedAt: string | null; expiresAt: string | null };

/** Every entry in the file, as "list --json" gives them. */
function listed(doc: Doc, issues = problems(doc)): Listed[] {
  const owner = profiles.owners(doc);
  const from = projects.owners(doc);
  const troubled = new Set(issues.map((i) => i.line));
  return doc.lines.flatMap((l, i) => {
    if (l.kind !== "entry" && l.kind !== "disabled") return [];
    const status: Row["status"] = l.kind === "disabled" ? "disabled" : troubled.has(i + 1) ? "problem" : "active";
    const { since, until } = document.timesOf(l);
    const comment = document.noteOf(l).replace(/[\x00-\x1f\x7f-\x9f]/g, "\ufffd");
    return [{
      line: i + 1, status, ip: l.ip, hosts: l.hosts.map(document.printable), pointsTo: destination(l.ip), alias: document.aliasOf(l), comment,
      profile: owner[i]?.name ?? null, project: from[i] ?? null,
      startedAt: since && l.kind === "entry" ? since.toISOString() : null, expiresAt: until ? until.toISOString() : null,
    }];
  });
}

const shownRow = (r: Listed): live.LiveRow => ({ ...r, note: r.comment, since: r.startedAt === null ? null : new Date(r.startedAt), until: r.expiresAt === null ? null : new Date(r.expiresAt) });

function list(path: string, filter: string | undefined, values: Values, only?: string): void {
  const doc = document.parse(store.read(path));
  const issues = problems(doc);
  if (only !== undefined) profiles.find(doc, only);
  const wanted = filter?.toLowerCase();
  const rows = listed(doc, issues).filter((r) => {
    if ((r.status === "disabled" && values.active) || (only !== undefined && r.profile !== only)) return false;
    return !wanted || [r.ip, r.status, r.pointsTo, r.comment, r.alias ?? "", r.profile ?? "", r.project ?? "", ...r.hosts].some((s) => s.toLowerCase().includes(wanted));
  });
  if (values.json) return out(JSON.stringify(rows, null, 2));

  if (rows.length === 0) {
    out(only !== undefined ? `Profile ${only} is empty.` : filter ? `No entries match "${filter}".` : 'There are no entries yet. Add one with: hostedit add 127.0.0.1 api.test');
  } else {
    const now = new Date();
    const drawn = process.stdout.isTTY ? draw(rows.map(shownRow), process.stdout.columns || 80, now, paint) : null;
    if (process.stdout.isTTY) out(paint("dim", path));
    if (drawn) {
      for (const line of drawn.lines) out(line);
      if (drawn.hidden.length > 0) out(paint("dim", `Left out, as the window is narrow: ${drawn.hidden.join(", ")}`));
    } else {
      // Not Math.max(...): a block list has more rows than a call can take arguments.
      const width = rows.reduce((max, r) => Math.max(max, r.ip.length), 0);
      for (const r of rows) {
        const marks = [r.status === "disabled" && "(disabled)", r.profile && `[${r.profile}]`, r.project && `[project ${r.project}]`, r.alias && `@${r.alias}`, r.expiresAt && `(until ${sayWhen(new Date(r.expiresAt), now)})`, r.comment && `# ${r.comment}`];
        out([r.ip.padEnd(width), r.hosts.join(" "), ...marks.filter(Boolean)].join("  "));
      }
    }
  }
  if (!process.stdout.isTTY) return;
  const count = (status: string): number => rows.filter((r) => r.status === status).length;
  const newest = store.backups(path)[0];
  const facts = [
    `${count("active") + count("problem")} active`,
    ...(values.active ? [] : [`${count("disabled")} disabled`]),
    newest ? `last backup ${ago(newest.when)}` : "no backups yet",
  ];
  out(paint("dim", facts.join("  •  ")));
  issues.push(...overdue(doc, new Date()));
  for (const i of issues.slice(0, 5)) out(paint("yellow", `▲ line ${i.line}: ${i.message}`));
  if (issues.length > 5) out(paint("yellow", `▲ ${plural(issues.length - 5, "more problem")}: hostedit check`));
}

const MARKS = { ok: "✓", problem: "✗", note: "•", unknown: "?" } as const;
const TONES = { ok: "green", problem: "red", note: "cyan", unknown: "yellow" } as const;

function showChecks(checks: Check[]): void {
  for (const c of checks) {
    out(process.stdout.isTTY ? `${paint(TONES[c.status], MARKS[c.status])} ${c.message}` : `${c.status}: ${c.message}`);
    if (c.next) out(`    ${c.next}`);
  }
}

const pathOf = (file: string | undefined): string => (file === undefined ? platform.defaultHostsPath() : resolve(file));

/** What could come next after these words. */
function next(words: string[], current: string): string[] {
  const valued = Object.entries(OPTIONS).flatMap(([name, o]) => (o.type === "string" ? [`--${name}`, ...("short" in o ? [`-${o.short}`] : [])].map((spelling) => [spelling, name]) : []));
  return complete(words, current, {
    commands: COMMANDS,
    aliases: ALIASES,
    valued: Object.fromEntries(valued),
    read: (file) => document.parse(store.read(pathOf(file))),
    backups: (file) => store.backups(pathOf(file)).map((b) => b.name),
  });
}

/** Answers the completion scripts. It stays silent about problems, because someone is in the middle of typing. */
function suggest(words: string[]): void {
  try {
    for (const line of next(words.slice(0, -1), (words.at(-1) ?? "").replace(/^\./, ""))) out(line);
  } catch {
    // Nothing to offer.
  }
}

/** How a command is written, from the help text so that the two can't differ. */
function syntaxOf(command: string, action: string | undefined): string[] {
  const forms = HELP.split("\n").flatMap((l) => /^ {2}(hostedit [a-z].*?)(?: {2,}|$)/.exec(l)?.[1] ?? []);
  const exact = forms.filter((f) => f.startsWith(`hostedit ${command} ${action} `));
  return exact.length > 0 ? exact : forms.filter((f) => f === `hostedit ${command}` || f.startsWith(`hostedit ${command} `));
}

/** Commands like the one that was left unfinished, with names from the file where there are any. */
function examples(command: string, args: string[], file: string | undefined): Try[] {
  const words = file === undefined ? [] : ["--file", file];
  const real = (kind: string[]): string[] => next([...words, ...kind], "").filter((name) => !PROTECTED.has(name)).slice(0, 3);
  const some = (): string => real(["doctor"])[0] ?? "api.test";
  switch (command) {
    case "add":
      return [{ run: ["add", "127.0.0.1", "api.test"] }];
    case "set":
      return [{ run: ["set", "127.0.0.1", some()] }];
    case "note":
      return [{ run: ["note", args[0] ?? some(), "what it is for"] }];
    case "alias":
      return [{ run: ["alias", args[0] ?? some(), "short-name"] }];
    case "enable":
    case "disable":
    case "doctor":
    case "use":
    case "export":
      return real([command]).map((name) => ({ run: [command, name] }));
    case "profile":
      return args[0] === "show" ? real(["profile", "show"]).map((name) => ({ run: ["profile", "show", name] })) : [];
    default:
      return [];
  }
}

/** Fills in what an error can say beyond its message. Whatever goes wrong here, the message itself still gets out. */
function explain(e: unknown, argv: string[]): Explained {
  const message = e instanceof Error ? e.message : String(e);
  if (!(e instanceof CliError)) return { message, suggestions: [] };
  const { tries = [], missing, change, tip } = e.help;
  const plain: Explained = { message, suggestions: [], ...(change ? { change } : {}), tip };
  try {
    const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: false });
    const [typed, ...args] = positionals;
    const command = typed === undefined ? "" : (ALIASES[typed] ?? typed);
    const file = typeof values.file === "string" ? values.file : undefined;
    const known = Object.hasOwn(COMMANDS, command);
    const all: Try[] = [...tries];
    if (missing !== undefined) {
      const lines = document.parse(store.read(pathOf(file))).lines.filter((l) => l.kind === "entry" || l.kind === "disabled");
      const names = [...lines.flatMap((l) => document.aliasOf(l) ?? []), ...lines.flatMap((l) => l.hosts.map((h) => h.toLowerCase()))];
      const guess = closest(missing, names.filter((n) => n !== missing.toLowerCase()));
      if (guess) all.push({ swap: [missing, guess] });
    }
    const shown = e.help.incomplete ? examples(command, args, file) : [];
    const build = (t: Try): string | null => rebuild(argv, OPTIONS, (c) => COMMANDS[c] ?? [], t);
    const suggestions = [...new Set([...all, ...shown].map(build).filter((s) => s !== null))];
    // With the very command to run at hand, how it's written in general is only noise.
    const syntax = e.code === EXIT.usage && known && (shown.length > 0 || suggestions.length === 0) ? syntaxOf(command, args[0]) : [];
    const help = e.code === EXIT.usage && suggestions.length === 0 && syntax.length === 0 ? 'Run "hostedit --help" to see the commands.' : undefined;
    return { ...plain, suggestions, syntax, examples: shown.length > 0 && all.length === 0, tip: tip ?? help };
  } catch {
    return plain;
  }
}

async function main(argv: string[]): Promise<number> {
  if (argv[0] === "__complete") {
    suggest(argv.slice(1));
    return EXIT.ok;
  }
  const { values, positionals } = parseCommandLine(argv);
  if (values.version) {
    const manifest = isSea() ? getAsset("package.json", "utf8") : readFileSync(new URL("../package.json", import.meta.url), "utf8");
    out(JSON.parse(manifest).version);
    return EXIT.ok;
  }
  const [typed, ...args] = positionals;
  if (values.help || typed === "help") {
    process.stdout.write(HELP);
    return EXIT.ok;
  }
  if (!typed && someoneThere(values)) return liveView(values);
  if (!typed) {
    process.stderr.write(HELP);
    return EXIT.usage;
  }
  if (typed === SWITCH && values.expect !== undefined) {
    const path = resolve(values.file ?? platform.defaultHostsPath());
    await change(path, (before) => document.serialize(switched(document.parse(before), args, startedNow(values))), values, () => []);
    return EXIT.ok;
  }
  const command = ALIASES[typed] ?? typed;
  const allowed = Object.hasOwn(COMMANDS, command) ? COMMANDS[command]! : null;
  if (!allowed) throw usage(`There is no command "${typed}".`, instead(typed, Object.keys(COMMANDS)));
  const stray = (Object.keys(values) as Option[]).find((o) => !allowed.includes(o));
  if (stray) throw usage(`"hostedit ${command}" has no --${stray} option.`);
  const most = { list: 1, restore: 1, use: 1, apply: 1, unapply: 1, export: 2, doctor: 1, completion: 1, check: 0, backups: 0, path: 0 }[command] ?? Infinity;
  if (values.note !== undefined) {
    if (values.comment !== undefined) throw usage("--note and --comment are the same option. Use one of them.");
    values.comment = values.note;
  }
  if (args.length > most) throw usage(`"hostedit ${command}" doesn't take "${args[most]}".`);

  const path = values.file === undefined ? platform.defaultHostsPath() : resolve(values.file);
  switch (command) {
    case "path":
      if (values.json) json({ ok: true, path });
      else out(path);
      return EXIT.ok;
    case "completion": {
      const wanted = args[0] === undefined ? null : script(args[0].toLowerCase());
      if (wanted === null) throw incomplete("completion", `one of these shells: ${SHELLS.join(", ")}`);
      process.stdout.write(wanted);
      return EXIT.ok;
    }
    case "doctor": {
      if (args[0] === undefined) throw incomplete("doctor", "an entry");
      const doc = document.parse(store.read(path));
      const host = entries.hostOf(doc, args[0]);
      const checks = await examine(host, doc, path === platform.defaultHostsPath());
      const near = nearestProject();
      const entry = checks.find((c) => c.name === "entry" && c.status === "problem");
      if (entry && near && !doc.lines.some((l) => l.hosts.some((h) => h.toLowerCase() === host))) {
        try {
          if (readProject(near).entries.some((e) => e.hosts.includes(host))) entry.next = "It's in this project's file. Use it: hostedit apply";
        } catch {
          // "apply" explains what's wrong with the file.
        }
      }
      const healthy = !checks.some((c) => c.status === "problem");
      if (values.json) json({ ok: true, host, healthy, checks });
      else showChecks(checks);
      return healthy ? EXIT.ok : EXIT.failed;
    }
    case "apply":
      return applyProject(path, args[0], values);
    case "export":
      exportProfile(path, args, values);
      return EXIT.ok;
    case "list":
      list(path, args[0], values);
      return EXIT.ok;
    case "check": {
      const doc = document.parse(store.read(path));
      const issues = [...problems(doc), ...overdue(doc, new Date())].sort((a, b) => a.line - b.line);
      if (values.json) out(JSON.stringify(issues, null, 2));
      else if (issues.length === 0) out("No problems found.");
      else for (const i of issues) out(`line ${i.line}: ${i.message}`);
      return issues.length === 0 ? EXIT.ok : EXIT.failed;
    }
    case "backups": {
      const all = store.backups(path);
      if (values.json) out(JSON.stringify(all, null, 2));
      else if (all.length === 0) out("There are no backups yet. The first change makes one.");
      else {
        show(
          [{ title: "#" }, { title: "Saved" }, { title: "Age", drop: 1 }, { title: "Backup", min: 20 }],
          all.map((b, i) => [
            { text: String(i + 1), paint: (t) => paint("bold", t) },
            { text: b.when.toLocaleString() },
            { text: ago(b.when), paint: (t) => paint("dim", t) },
            { text: b.name },
          ]),
          () => all.map((b, i) => `${String(i + 1).padStart(3)}  ${b.when.toLocaleString()}  ${b.name}`),
        );
        if (process.stdout.isTTY) out(paint("dim", "Put one back with: hostedit restore <#>"));
      }
      return EXIT.ok;
    }
    case "restore": {
      const backup = pickBackup(path, args[0]);
      if (values.expect === undefined && !values.json) out(`Restoring ${backup.name}`);
      const bytes = store.read(backup.path);
      await change(path, () => bytes, values, () => ["restore", backup.name], { restored: backup.name });
      return EXIT.ok;
    }
    // Two of the profile commands only read. The others are changes like any other.
    case "profile":
      if (args[0] === "list" && args.length === 1) {
        listProfiles(path, values);
        return EXIT.ok;
      }
      if (args[0] === "show" && args.length === 2) {
        list(path, undefined, values, profiles.requireProfile(args[1]!));
        return EXIT.ok;
      }
      if (!PROFILE_ACTIONS.includes(args[0] ?? "")) {
        if (args[0] === undefined) throw incomplete("profile", `one of these: ${PROFILE_ACTIONS.join(", ")}`);
        throw usage(`There is no "hostedit profile ${args[0]}".`, instead(args[0], PROFILE_ACTIONS));
      }
    // falls through
    default: {
      const edit = planner(command, args, values);
      const starts = ["add", "set", "enable", "use"].includes(command);
      const plan = (doc: Doc): Doc => (starts ? stamp(doc, edit(doc), startedNow(values)) : edit(doc));
      const flags = [
        ...(values.comment === undefined ? [] : [`--comment=${values.comment}`]),
        ...(values.alias === undefined ? [] : [`--alias=${values.alias}`]),
        ...(values.ip === undefined ? [] : [`--ip=${values.ip}`]),
        // As the time it comes to, since an administrator may be in another time zone.
        ...(endOf(values) === undefined ? [] : [`--until=${endOf(values)?.toISOString() ?? "never"}`]),
        ...(values.profile === undefined ? [] : [`--profile=${values.profile}`]),
        ...(values.none ? ["--none"] : []),
        ...(values.all ? ["--all"] : []),
        ...(values.clear ? ["--clear"] : []),
        ...(values.force ? ["--force"] : []),
      ];
      await change(path, (before) => document.serialize(plan(document.parse(before))), values, () => [...flags, "--", command, ...args], { hint: (after) => [notInEffect(command, args, values.profile, after), endOf(values) ? noTimer(path) : null].filter(Boolean).join(" ") || null });
      return EXIT.ok;
    }
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  process.exitCode = e instanceof CliError ? e.code : EXIT.failed;
  const asJson = process.argv.includes("--json");
  const explained = explain(e, process.argv.slice(2));
  showError(explained, asJson);
  if (asJson) json({ ok: false, code: process.exitCode, message: explained.message, suggestions: explained.suggestions });
}
// A name lookup that never answers would otherwise keep the program open.
if (process.argv[2] === "doctor") process.stdout.write("", () => process.exit());
