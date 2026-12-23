#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as document from "./document.ts";
import type { Doc } from "./document.ts";
import { ChangedError, CliError, EXIT, PermissionError } from "./errors.ts";
import * as platform from "./platform.ts";
import * as store from "./store.ts";
import { hostProblem, isLoopback, requireComment, requireHost, requireIp } from "./validate.ts";

const HELP = `hostedit: edit this computer's hosts file safely

Usage
  hostedit list [text]               Show the entries, or those containing text
  hostedit add <ip> <host>...        Add names; refuses if one points elsewhere
  hostedit set <ip> <host>...        Point names at an address, replacing the old one
  hostedit remove <host>...          Delete names
  hostedit disable <host>...         Comment names out
  hostedit enable <host>...          Bring disabled names back
  hostedit check                     Look for broken, repeated or clashing lines
  hostedit backups                   List the automatic backups
  hostedit restore [backup]          Put a backup back (the newest by default)
  hostedit path                      Print where the hosts file is

Options
  -n, --dry-run        Show the change without making it
  -e, --elevate        Ask for administrator rights if they are needed
                       (HOSTEDIT_ELEVATE=1 makes this the default)
  -c, --comment <text> Note to put after the entry (add, set)
      --ip <ip>        Only the entry with this address (remove, disable, enable)
  -a, --all            Include disabled entries (list, remove)
      --force          Allow changes to localhost and this computer's own name
      --json           Machine-readable output (list, check, backups)
  -f, --file <path>    Work on another file
  -h, --help           Show this help
  -v, --version        Show the version

Every change is backed up next to the hosts file first.
Exit codes: 0 done, 1 failed or problems found, 2 wrong usage, 3 no permission, 4 file changed meanwhile
`;

const OPTIONS = {
  "dry-run": { type: "boolean", short: "n" },
  elevate: { type: "boolean", short: "e" },
  comment: { type: "string", short: "c" },
  ip: { type: "string" },
  all: { type: "boolean", short: "a" },
  force: { type: "boolean" },
  json: { type: "boolean" },
  file: { type: "string", short: "f" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  // Set by hostedit itself when it runs again with administrator rights.
  expect: { type: "string" },
} as const;

type Option = keyof typeof OPTIONS;
const WRITE: Option[] = ["dry-run", "elevate", "file", "expect"];
const COMMANDS: Record<string, Option[]> = {
  list: ["all", "json", "file"],
  add: [...WRITE, "comment", "force"],
  set: [...WRITE, "comment", "force"],
  remove: [...WRITE, "ip", "all", "force"],
  disable: [...WRITE, "ip", "force"],
  enable: [...WRITE, "ip"],
  check: ["json", "file"],
  backups: ["json", "file"],
  restore: WRITE,
  path: ["file"],
};
const ALIASES: Record<string, string> = { ls: "list", rm: "remove" };

const PROTECTED = new Set(["localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback", "broadcasthost", hostname().toLowerCase()]);

const color = (code: number, text: string): string =>
  process.stdout.isTTY && !process.env["NO_COLOR"] ? `\x1b[${code}m${text}\x1b[0m` : text;
const out = (text: string): void => void process.stdout.write(`${text}\n`);
const usage = (message: string): CliError => new CliError(`${message}\nRun "hostedit --help" to see the commands.`, EXIT.usage);

function parseCommandLine(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (e) {
    throw usage((e as Error).message.split(". ")[0]!);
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

function showDiff(before: Buffer, after: Buffer): void {
  let rows: document.DiffRow[];
  try {
    rows = document.diff(document.parse(before), document.parse(after));
  } catch {
    // Restoring over a damaged file: there are no lines to compare.
    return out("  (the whole file is replaced)");
  }
  if (rows.length === 0) out("  (only line endings differ)");
  for (const row of rows.slice(0, 40)) {
    out(color(row.sign === "+" ? 32 : 31, `  ${row.sign} ${document.printable(row.text)}`));
  }
  if (rows.length > 40) out(`  and ${rows.length - 40} more lines`);
}

/** Makes the change, or shows it, and says what happened. */
function change(path: string, plan: (before: Buffer) => Buffer, values: Values, rerun: string[]): void {
  for (let attempt = 1; ; attempt++) {
    const before = store.read(path);
    if (values.expect !== undefined && store.sha256(before) !== values.expect) throw new ChangedError(path);
    const after = plan(before);
    if (after.equals(before)) return out("Nothing to change, it's already that way.");
    const show = (title: string): void => {
      out(title);
      showDiff(before, after);
    };
    if (values["dry-run"]) return show(`Dry run, nothing was written to ${path}`);
    platform.assertNotReadOnly(path);

    let backup: store.Backup | undefined;
    try {
      backup = store.commit(path, before, after);
    } catch (e) {
      if (e instanceof ChangedError && values.expect === undefined && attempt < 5) continue;
      if (!(e instanceof PermissionError)) throw e;
      const elevate = values.elevate || (process.env["HOSTEDIT_ELEVATE"] === "1" && values.expect === undefined);
      if (!elevate) throw new PermissionError(`${e.message}\n${platform.permissionHint()}`);
      show(`Asking for administrator rights to change ${path}`);
      platform.runElevated([fileURLToPath(import.meta.url), ...rerun, "--file", path, "--expect", store.sha256(before)]);
      if (!store.read(path).equals(after)) throw new CliError(`${path} doesn't hold the expected content. Run "hostedit check" and "hostedit backups".`);
      return out(`Done. Backup: ${store.backups(path)[0]?.name ?? "not found"}`);
    }
    if (values.expect !== undefined) return;
    show(`Changed ${path}`);
    out(`Backup: ${backup.name}`);
    if (/^# This file was automatically generated by WSL/m.test(after.toString("latin1"))) {
      out("Note: WSL rebuilds this file when it restarts, unless generateHosts=false is set in /etc/wsl.conf.");
    }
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

function list(path: string, filter: string | undefined, values: Values): void {
  const doc = document.parse(store.read(path));
  const rows = doc.lines
    .map((l, i) => ({ line: i + 1, ip: l.ip, hosts: [...l.hosts], enabled: l.kind === "entry", comment: document.commentOf(l), kind: l.kind }))
    .filter((r) => r.kind === "entry" || (values.all && r.kind === "disabled"))
    .filter((r) => !filter || [r.ip, ...r.hosts, r.comment].some((s) => s.toLowerCase().includes(filter.toLowerCase())))
    .map(({ kind, ...r }) => r);
  if (values.json) return out(JSON.stringify(rows, null, 2));
  if (rows.length === 0) return out(filter ? `No entries match "${filter}".` : "There are no entries.");
  const width = Math.max(...rows.map((r) => r.ip.length));
  for (const r of rows) {
    const hosts = r.hosts.map(document.printable).join(" ");
    const note = r.comment ? `  # ${r.comment.replace(/[\x00-\x1f\x7f-\x9f]/g, "\ufffd")}` : "";
    out(r.enabled ? `${r.ip.padEnd(width)}  ${hosts}${color(2, note)}` : color(2, `${r.ip.padEnd(width)}  ${hosts}  (disabled)${note}`));
  }
}

function main(argv: string[]): number {
  const { values, positionals } = parseCommandLine(argv);
  if (values.version) {
    out(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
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
  if (!allowed) throw usage(`There is no command "${typed}".`);
  const stray = (Object.keys(values) as Option[]).find((o) => !allowed.includes(o));
  if (stray) throw usage(`"hostedit ${command}" has no --${stray} option.`);
  const most = { list: 1, restore: 1, check: 0, backups: 0, path: 0 }[command] ?? Infinity;
  if (args.length > most) throw usage(`"hostedit ${command}" doesn't take "${args[most]}".`);

  const path = values.file === undefined ? platform.defaultHostsPath() : resolve(values.file);
  switch (command) {
    case "path":
      out(path);
      return EXIT.ok;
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
      else all.forEach((b, i) => out(`${String(i + 1).padStart(3)}  ${b.when.toLocaleString()}  ${b.name}`));
      return EXIT.ok;
    }
    case "restore": {
      const backup = pickBackup(path, args[0]);
      if (values.expect === undefined) out(`Restoring ${backup.name}`);
      const bytes = store.read(backup.path);
      change(path, () => bytes, values, ["restore", backup.name]);
      return EXIT.ok;
    }
    default: {
      const plan = planner(command, args, values);
      const flags = [
        ...(values.comment === undefined ? [] : [`--comment=${values.comment}`]),
        ...(values.ip === undefined ? [] : [`--ip=${values.ip}`]),
        ...(values.all ? ["--all"] : []),
        ...(values.force ? ["--force"] : []),
      ];
      change(path, (before) => document.serialize(plan(document.parse(before))), values, [command, ...args, ...flags]);
      return EXIT.ok;
    }
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`hostedit: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = e instanceof CliError ? e.code : EXIT.failed;
}
