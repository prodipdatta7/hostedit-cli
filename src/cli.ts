#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { getAsset, isSea } from "node:sea";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { complete, script, SHELLS } from "./completion.ts";
import { examine, type Check } from "./doctor.ts";
import * as document from "./document.ts";
import type { Doc } from "./document.ts";
import { ChangedError, CliError, EXIT, PermissionError } from "./errors.ts";
import * as platform from "./platform.ts";
import * as store from "./store.ts";
import { closest } from "./suggest.ts";
import { table, type Cell, type Column, type Paint } from "./table.ts";
import { destination, hostProblem, isLoopback, requireComment, requireHost, requireIp } from "./validate.ts";

const HELP = `hostedit: edit this computer's hosts file safely

Usage
  hostedit list [text]               Show the entries, or those containing text
  hostedit add <ip> <host>...        Add names; refuses if one points elsewhere
  hostedit set <ip> <host>...        Point names at an address, replacing the old one
  hostedit remove <host>...          Delete names
  hostedit disable <host>...         Comment names out
  hostedit enable <host>...          Bring disabled names back
  hostedit note <host> <text>        Put a note on an entry; --clear takes it off
  hostedit check                     Look for broken, repeated or clashing lines
  hostedit doctor <host>             Find out why a name doesn't go where you expect
  hostedit backups                   List the automatic backups
  hostedit restore [backup]          Put a backup back (the newest by default)
  hostedit path                      Print where the hosts file is
  hostedit completion <shell>        Print a script that completes commands and names
                                     (bash, zsh, fish, powershell)

Options
  -n, --dry-run        Show the change without making it
  -e, --elevate        Ask for administrator rights if they are needed
                       (HOSTEDIT_ELEVATE=1 makes this the default)
  -c, --note <text>    Note to put after the entry (add, set); --comment works too
      --clear          Take the note off (note)
      --ip <ip>        Only the entry with this address (remove, disable, enable, note)
  -a, --all            Delete disabled entries too (remove)
      --active         Leave out disabled entries (list)
      --force          Allow changes to localhost and this computer's own name
      --json           Machine-readable output, for errors too
  -f, --file <path>    Work on another file
  -h, --help           Show this help
  -v, --version        Show the version

"list" and "backups" draw a table in a terminal and print plain lines when piped.
Every change is backed up next to the hosts file first.
Exit codes: 0 done, 1 failed or problems found, 2 wrong usage, 3 no permission, 4 file changed meanwhile
`;

const OPTIONS = {
  "dry-run": { type: "boolean", short: "n" },
  elevate: { type: "boolean", short: "e" },
  comment: { type: "string", short: "c" },
  note: { type: "string" },
  clear: { type: "boolean" },
  ip: { type: "string" },
  all: { type: "boolean", short: "a" },
  active: { type: "boolean" },
  force: { type: "boolean" },
  json: { type: "boolean" },
  file: { type: "string", short: "f" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  // Set by hostedit itself when it runs again with administrator rights.
  expect: { type: "string" },
} as const;

type Option = keyof typeof OPTIONS;
const WRITE: Option[] = ["dry-run", "elevate", "json", "file", "expect"];
const COMMANDS: Record<string, Option[]> = {
  list: ["active", "json", "file"],
  add: [...WRITE, "comment", "note", "force"],
  set: [...WRITE, "comment", "note", "force"],
  remove: [...WRITE, "ip", "all", "force"],
  disable: [...WRITE, "ip", "force"],
  enable: [...WRITE, "ip"],
  note: [...WRITE, "comment", "note", "clear", "ip"],
  check: ["json", "file"],
  doctor: ["json", "file"],
  backups: ["json", "file"],
  restore: WRITE,
  path: ["json", "file"],
  completion: [],
};
const ALIASES: Record<string, string> = { ls: "list", rm: "remove" };

const PROTECTED = new Set(["localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback", "broadcasthost", hostname().toLowerCase()]);

/** What Node has to be told to run. The standalone program is Node and script in one. */
const SCRIPT = isSea() ? [] : [fileURLToPath(import.meta.url)];

const CODES = { bold: 1, dim: 2, red: 31, green: 32, yellow: 33, cyan: 36 };
const paint: Paint = (style, text) => (process.stdout.isTTY && !process.env["NO_COLOR"] ? `\x1b[${CODES[style]}m${text}\x1b[0m` : text);
const out = (text: string): void => void process.stdout.write(`${text}\n`);
const usage = (message: string): CliError => new CliError(`${message}\nRun "hostedit --help" to see the commands.`, EXIT.usage);

function didYouMean(typed: string | undefined, words: string[], prefix = ""): string {
  const guess = typed === undefined ? null : closest(typed, words);
  return guess ? ` Did you mean "${prefix}${guess}"?` : "";
}

const json = (value: unknown): void => out(JSON.stringify(value, null, 2));

function parseCommandLine(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (e) {
    const message = (e as Error).message.split(". ")[0]!;
    const typed = /^Unknown option '--([^']+)'/.exec(message)?.[1];
    throw usage(message.replace(/\.?$/, ".") + didYouMean(typed, Object.keys(OPTIONS).filter((o) => o !== "expect"), "--"));
  }
}

type Values = ReturnType<typeof parseCommandLine>["values"];

function guard(names: string[], values: Values, action: string): void {
  const name = names.find((n) => PROTECTED.has(n));
  if (name && !values.force) {
    throw new CliError(`${name} is a name this computer relies on, so hostedit won't ${action} it unless you add --force.`);
  }
}

/** Turns the arguments into one function from the current file to the new one. */
function planner(command: string, args: string[], values: Values): (doc: Doc) => Doc {
  if (command === "add" || command === "set") {
    const [address, ...names] = args;
    if (!address || names.length === 0) throw usage(`Usage: hostedit ${command} <ip> <host>...`);
    if (names.length === 1 && !hostProblem(address)) throw usage(`The address goes first: hostedit ${command} ${names[0]} ${address}`);
    const ip = requireIp(address);
    const hosts = names.map(requireHost);
    const comment = requireComment(values.comment ?? "");
    if (!isLoopback(ip)) guard(hosts, values, "point elsewhere with");
    const edit = command === "add" ? document.add : document.set;
    return (doc) => hosts.reduce((d, h) => edit(d, ip, h, comment), doc);
  }
  if (command === "note") {
    const [name, ...words] = args;
    const given = words.length > 0 ? words.join(" ") : values.comment;
    if (!name || (given === undefined) === !values.clear) throw usage('Usage: hostedit note <host> <text>, or: hostedit note <host> --clear');
    if (words.length > 0 && values.comment !== undefined) throw usage("Give the note once, either after the name or as an option.");
    const text = requireComment(given ?? "");
    if (!text && !values.clear) throw usage(`That note is empty. To take a note off, run: hostedit note ${name} --clear`);
    const selector = { host: requireHost(name), ip: values.ip === undefined ? undefined : requireIp(values.ip) };
    // The rerun with administrator rights gets the note as an option, so one that starts with a dash is safe.
    values.comment = values.clear ? undefined : text;
    args.length = 1;
    return (doc) => document.note(doc, selector, text);
  }
  if (args.length === 0) throw usage(`Usage: hostedit ${command} <host>...`);
  const hosts = args.map(requireHost);
  const ip = values.ip === undefined ? undefined : requireIp(values.ip);
  if (command !== "enable") guard(hosts, values, command);
  return (doc) =>
    hosts.reduce((d, host) => {
      if (command === "remove") return document.remove(d, { host, ip }, values.all);
      return command === "disable" ? document.disable(d, { host, ip }) : document.enable(d, { host, ip });
    }, doc);
}

/** The lines that change, or null when a damaged file is replaced and there are none to compare. */
function changedLines(before: Buffer, after: Buffer): document.DiffRow[] | null {
  try {
    return document.diff(document.parse(before), document.parse(after)).map((row) => ({ ...row, text: document.printable(row.text) }));
  } catch {
    return null;
  }
}

function showDiff(rows: document.DiffRow[] | null): void {
  if (rows === null) return out("  (the whole file is replaced)");
  if (rows.length === 0) out("  (only line endings differ)");
  for (const row of rows.slice(0, 40)) out(paint(row.sign === "+" ? "green" : "red", `  ${row.sign} ${row.text}`));
  if (rows.length > 40) out(`  and ${rows.length - 40} more lines`);
}

const WSL_NOTE = "WSL rebuilds this file when it restarts, unless generateHosts=false is set in /etc/wsl.conf.";

/** Makes the change, or shows it, and says what happened. */
function change(path: string, plan: (before: Buffer) => Buffer, values: Values, rerun: string[], restored: string | null = null): void {
  for (let attempt = 1; ; attempt++) {
    const before = store.read(path);
    if (values.expect !== undefined && store.sha256(before) !== values.expect) throw new ChangedError(path);
    const after = plan(before);
    const same = after.equals(before);
    const note = /^# This file was automatically generated by WSL/m.test(after.toString("latin1")) ? WSL_NOTE : null;
    const rows = same ? [] : changedLines(before, after);
    const result = (changed: boolean, backup: string | null): void =>
      json({ ok: true, changed, dryRun: values["dry-run"] ?? false, path, restored, backup, diff: rows, note: changed ? note : null });
    const report = (title: string): void => {
      if (values.json) return;
      out(title);
      showDiff(rows);
    };
    if (same) return values.json ? result(false, null) : out("Nothing to change, it's already that way.");
    if (values["dry-run"]) return values.json ? result(false, null) : report(`Dry run, nothing was written to ${path}`);
    platform.assertNotReadOnly(path);

    let backup: store.Backup | undefined;
    try {
      backup = store.commit(path, before, after);
    } catch (e) {
      if (e instanceof ChangedError && values.expect === undefined && attempt < 5) continue;
      if (!(e instanceof PermissionError)) throw e;
      const elevate = values.elevate || (process.env["HOSTEDIT_ELEVATE"] === "1" && values.expect === undefined);
      if (!elevate) throw new PermissionError(`${e.message}\n${platform.permissionHint()}`);
      report(`Asking for administrator rights to change ${path}`);
      platform.runElevated(process.execPath, [...SCRIPT, ...rerun, "--file", path, "--expect", store.sha256(before)]);
      if (!store.read(path).equals(after)) throw new CliError(`${path} doesn't hold the expected content. Run "hostedit check" and "hostedit backups".`);
      const saved = store.backups(path)[0]?.name ?? null;
      return values.json ? result(true, saved) : out(`Done. Backup: ${saved ?? "not found"}`);
    }
    if (values.expect !== undefined) return;
    if (values.json) return result(true, backup.name);
    report(`Changed ${path}`);
    out(`Backup: ${backup.name}`);
    if (note) out(`Note: ${note}`);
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
  const drawn = process.stdout.isTTY ? table(columns, rows, process.stdout.columns || 80, paint) : null;
  for (const line of drawn ?? plain()) out(line);
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

function ago(when: Date): string {
  const minutes = Math.round((Date.now() - when.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;
  if (minutes < 48 * 60) return `${plural(Math.round(minutes / 60), "hour")} ago`;
  return `${plural(Math.round(minutes / 1440), "day")} ago`;
}

function list(path: string, filter: string | undefined, values: Values): void {
  const doc = document.parse(store.read(path));
  const issues = document.check(doc);
  const troubled = new Set(issues.map((i) => i.line));
  const wanted = filter?.toLowerCase();
  const rows = doc.lines.flatMap((l, i) => {
    if (l.kind !== "entry" && (l.kind !== "disabled" || values.active)) return [];
    const status = l.kind === "disabled" ? "disabled" : troubled.has(i + 1) ? "problem" : "active";
    const comment = document.commentOf(l).replace(/[\x00-\x1f\x7f-\x9f]/g, "\ufffd");
    const row = { line: i + 1, status, ip: l.ip, hosts: l.hosts.map(document.printable), pointsTo: destination(l.ip), comment };
    return !wanted || [row.ip, row.status, row.pointsTo, comment, ...row.hosts].some((s) => s.toLowerCase().includes(wanted)) ? [row] : [];
  });
  if (values.json) return out(JSON.stringify(rows, null, 2));

  if (rows.length === 0) {
    out(filter ? `No entries match "${filter}".` : 'There are no entries yet. Add one with: hostedit add 127.0.0.1 api.test');
  } else {
    // What's in effect comes first. The line column still says where each one is.
    const sorted = [...rows.filter((r) => r.status !== "disabled"), ...rows.filter((r) => r.status === "disabled")];
    const mark = { active: "●", disabled: "○", problem: "▲" };
    const tone = { active: "green", disabled: "dim", problem: "yellow" } as const;
    const cells = sorted.map((r): Cell[] => {
      const status = r.status as keyof typeof mark;
      const quiet = (style: Parameters<Paint>[0] | null) => (t: string) =>
        status === "disabled" ? paint("dim", t) : style ? paint(style, t) : t;
      return [
        { text: `${mark[status]} ${status}`, paint: (t) => paint(tone[status], t) },
        { text: r.hosts.join("\n"), paint: quiet("bold") },
        { text: r.ip, paint: quiet("cyan") },
        { text: r.pointsTo, paint: quiet(null) },
        { text: r.comment, paint: quiet(null) },
        { text: String(r.line), paint: quiet("dim") },
      ];
    });
    const columns: Column[] = [
      { title: "Status" },
      { title: "Host", min: 16 },
      { title: "Address" },
      { title: "Points to", optional: true },
      { title: "Note", min: 10 },
      { title: "Line", optional: true },
    ];
    if (process.stdout.isTTY) out(paint("dim", path));
    show(columns, cells, () => {
      // Not Math.max(...): a block list has more rows than a call can take arguments.
      const width = rows.reduce((max, r) => Math.max(max, r.ip.length), 0);
      return rows.map((r) => `${r.ip.padEnd(width)}  ${r.hosts.join(" ")}${r.status === "disabled" ? "  (disabled)" : ""}${r.comment ? `  # ${r.comment}` : ""}`);
    });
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

/** Answers the completion scripts. It stays silent about problems, because someone is in the middle of typing. */
function suggest(words: string[]): void {
  const pathOf = (file: string | undefined): string => (file === undefined ? platform.defaultHostsPath() : resolve(file));
  const valued = Object.entries(OPTIONS).flatMap(([name, o]) => (o.type === "string" ? [`--${name}`, ...("short" in o ? [`-${o.short}`] : [])].map((spelling) => [spelling, name]) : []));
  try {
    const found = complete(words.slice(0, -1), (words.at(-1) ?? "").replace(/^\./, ""), {
      commands: COMMANDS,
      aliases: ALIASES,
      valued: Object.fromEntries(valued),
      read: (file) => document.parse(store.read(pathOf(file))),
      backups: (file) => store.backups(pathOf(file)).map((b) => b.name),
    });
    for (const line of found) out(line);
  } catch {
    // Nothing to offer.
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
  if (!typed) {
    process.stderr.write(HELP);
    return EXIT.usage;
  }
  const command = ALIASES[typed] ?? typed;
  const allowed = Object.hasOwn(COMMANDS, command) ? COMMANDS[command]! : null;
  if (!allowed) throw usage(`There is no command "${typed}".${didYouMean(typed, Object.keys(COMMANDS))}`);
  const stray = (Object.keys(values) as Option[]).find((o) => !allowed.includes(o));
  if (stray) throw usage(`"hostedit ${command}" has no --${stray} option.`);
  const most = { list: 1, restore: 1, doctor: 1, completion: 1, check: 0, backups: 0, path: 0 }[command] ?? Infinity;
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
      if (wanted === null) throw usage(`Usage: hostedit completion <${SHELLS.join("|")}>`);
      process.stdout.write(wanted);
      return EXIT.ok;
    }
    case "doctor": {
      if (args[0] === undefined) throw usage("Usage: hostedit doctor <host>");
      const host = requireHost(args[0]);
      const checks = await examine(host, document.parse(store.read(path)), path === platform.defaultHostsPath());
      const healthy = !checks.some((c) => c.status === "problem");
      if (values.json) json({ ok: true, host, healthy, checks });
      else showChecks(checks);
      return healthy ? EXIT.ok : EXIT.failed;
    }
    case "list":
      list(path, args[0], values);
      return EXIT.ok;
    case "check": {
      const issues = document.check(document.parse(store.read(path)));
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
          [{ title: "#" }, { title: "Saved" }, { title: "Age", optional: true }, { title: "Backup", min: 20 }],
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
      change(path, () => bytes, values, ["restore", backup.name], backup.name);
      return EXIT.ok;
    }
    default: {
      const plan = planner(command, args, values);
      const flags = [
        ...(values.comment === undefined ? [] : [`--comment=${values.comment}`]),
        ...(values.ip === undefined ? [] : [`--ip=${values.ip}`]),
        ...(values.all ? ["--all"] : []),
        ...(values.clear ? ["--clear"] : []),
        ...(values.force ? ["--force"] : []),
      ];
      change(path, (before) => document.serialize(plan(document.parse(before))), values, [command, ...args, ...flags]);
      return EXIT.ok;
    }
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  const message = e instanceof Error ? e.message : String(e);
  process.exitCode = e instanceof CliError ? e.code : EXIT.failed;
  process.stderr.write(`hostedit: ${message}\n`);
  if (process.argv.includes("--json")) json({ ok: false, code: process.exitCode, message });
}
// A name lookup that never answers would otherwise keep the program open.
if (process.argv[2] === "doctor") process.stdout.write("", () => process.exit());
