// Edits the real hosts file through the built program, so it only runs on a
// throwaway CI machine. `npm test` never touches the real file.
// Give it the path of a standalone program to test that instead of dist.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as absolute } from "node:path";
import { fileURLToPath } from "node:url";
import { runElevated } from "../dist/platform.js";
import { linuxScript, macScript, windowsScript } from "../dist/timer.js";
import { sha256 } from "../dist/store.js";

if (process.env.GITHUB_ACTIONS !== "true") {
  console.error("This changes the real hosts file and is meant for CI only.");
  process.exit(1);
}

const windows = process.platform === "win32";
const built = process.argv[2];
const program = built ? absolute(built) : process.execPath;
const script = built ? [] : [fileURLToPath(new URL("../dist/cli.js", import.meta.url))];
function hostedit(...args) {
  const { status, text } = run(...args);
  assert.equal(status, 0);
  return text;
}
function run(...args) {
  const r = spawnSync(program, [...script, ...args], { encoding: "utf8" });
  console.log(`> hostedit ${args.join(" ")}\n${r.stdout}${r.stderr}`);
  return { status: r.status, text: r.stdout.trim() };
}
/** The status of each of doctor's checks, such as { entry: "ok", resolves: "ok" }. */
function doctor(name) {
  const { status, text } = run("doctor", name, "--json");
  const { healthy, checks } = JSON.parse(text);
  assert.equal(status, healthy ? 0 : 1);
  return Object.fromEntries(checks.map((c) => [c.name, c.status]).reverse());
}
const resolve = async (name) => (await lookup(name, { family: 4 })).address;

const path = hostedit("path");
const permissions = () =>
  windows
    ? spawnSync("icacls", [path], { encoding: "utf8" }).stdout
    : spawnSync("ls", ["-lL", path], { encoding: "utf8" }).stdout.split(/\s+/).slice(0, 4).join(" ");
const original = readFileSync(path);
const before = permissions();
console.log(before);

hostedit("add", "10.11.12.13", "one.hostedit.test", "--elevate");
assert.equal(await resolve("one.hostedit.test"), "10.11.12.13");

// CI is already an administrator on Windows, so go through the elevation step directly.
const note = `it's "quoted" \\ and ’curly’`;
runElevated(program, [...script, "add", "10.11.12.14", "two.hostedit.test", `--comment=${note}`, "--file", path, "--expect", sha256(readFileSync(path))]);
assert.equal(await resolve("two.hostedit.test"), "10.11.12.14");
assert.equal(JSON.parse(hostedit("list", "two.hostedit.test", "--json"))[0].comment, note);
assert.throws(() => runElevated(program, [...script, "add", "10.11.12.15", "three.hostedit.test", "--file", path, "--expect", "0"]), /changed in the meantime/);

// Doctor, on a healthy name and on ones broken on purpose.
const healthy = doctor("one.hostedit.test");
assert.deepEqual([healthy.entry, healthy.resolves, healthy.browser], ["ok", "ok", "note"]);
assert.equal(JSON.parse(hostedit("disable", "one.hostedit.test", "--elevate", "--json")).changed, true);
assert.equal(doctor("one.hostedit.test").entry, "problem");
assert.equal(doctor("www.two.hostedit.test").entry, "problem");
const known = JSON.parse(run("doctor", "two.hostedit.test", "--json").text);
assert.match(known.checks.find((c) => c.name === "resolves").message, /10\.11\.12\.14/);

// A note on a disabled entry, through the elevation step.
runElevated(program, [...script, "note", "one.hostedit.test", `--comment=${note}`, "--file", path, "--expect", sha256(readFileSync(path))]);
const noted = JSON.parse(hostedit("list", "one.hostedit.test", "--json"))[0];
assert.deepEqual([noted.status, noted.comment], ["disabled", note]);

hostedit("note", "one.hostedit.test", "-", "typed", "--elevate");
assert.equal(JSON.parse(hostedit("list", "one.hostedit.test", "--json"))[0].comment, "- typed");

// Just pressing Enter at the question is enough to get the change made.
if (process.platform === "linux") {
  const command = [program, ...script, "add", "10.11.12.41", "asked.hostedit.test"].map((w) => `'${w}'`).join(" ");
  const asked = spawnSync("script", ["-qec", command, "/dev/null"], { encoding: "utf8", input: "\n" });
  console.log(asked.stdout);
  assert.match(asked.stdout, /administrator rights now\?/);
  assert.equal(asked.status, 0);
  assert.equal(await resolve("asked.hostedit.test"), "10.11.12.41");
}

// Aliases and notes, some with awkward characters, survive the way through the administrator prompt.
hostedit("add", "10.11.12.31", "alias.hostedit.test", "--alias", "short", "--elevate");
hostedit("set", "10.11.12.32", "short", "--note", `it's a "note" & more`, "--elevate");
assert.equal(await resolve("alias.hostedit.test"), "10.11.12.32");
hostedit("disable", `it's a "note" & more`, "--elevate");
assert.equal(doctor("short").entry, "problem");
hostedit("remove", "short", "--all", "--elevate");

// Switching profiles changes where a name really goes.
hostedit("add", "10.11.12.21", "switch.hostedit.test", "--profile", "first", "--elevate");
hostedit("add", "10.11.12.22", "switch.hostedit.test", "--profile", "second", "--elevate");
hostedit("use", "first", "--elevate");
assert.equal(await resolve("switch.hostedit.test"), "10.11.12.21");
hostedit("use", "second", "--elevate");
assert.equal(await resolve("switch.hostedit.test"), "10.11.12.22");
hostedit("use", "--none", "--elevate");
assert.equal(doctor("switch.hostedit.test").entry, "problem");

// A project's entries, through the elevation step, from a folder with an awkward name.
const project = join(mkdtempSync(join(tmpdir(), "hostedit-")), "it's a shop & more");
mkdirSync(project);
const file = join(project, ".hostedit");
writeFileSync(file, "# hostedit:project shop\n10.11.12.51 shop.hostedit.test\n");
hostedit("apply", project, "--yes", "--elevate");
assert.equal(await resolve("shop.hostedit.test"), "10.11.12.51");
hostedit("apply", project, "--check");
// Swapped after it was agreed to: refused.
writeFileSync(file, "# hostedit:project shop\n10.11.12.52 shop.hostedit.test\n");
const current = readFileSync(path);
assert.throws(() => runElevated(program, [...script, "--file", path, "--expect", sha256(current), "--result", sha256(current), "--yes", "--", "apply", file]), /changed in the meantime/);
assert.deepEqual(readFileSync(path), current);
if (process.platform === "linux") {
  // One Enter for the change, and then sudo without a second question.
  const command = [program, ...script, "apply"].map((w) => `'${w}'`).join(" ");
  const asked = spawnSync("script", ["-qec", command, "/dev/null"], { encoding: "utf8", input: "\n", cwd: project });
  console.log(asked.stdout);
  assert.match(asked.stdout, /Make this change\?/);
  assert.doesNotMatch(asked.stdout, /administrator rights now\?/);
  assert.equal(asked.status, 0);
  assert.equal(await resolve("shop.hostedit.test"), "10.11.12.52");
  // Someone else's file in a folder above this one is left alone.
  mkdirSync(join(project, "inside"));
  assert.equal(spawnSync("sudo", ["chown", "nobody", file]).status, 0);
  const theirs = spawnSync(program, [...script, "apply", "--check"], { encoding: "utf8", cwd: join(project, "inside") });
  assert.match(theirs.stderr, /belongs to another user/);
}
hostedit("unapply", "shop", "--elevate");
assert.equal(doctor("shop.hostedit.test").entry, "problem");

// The timer that turns entries off. Everything it leaves on the system is looked at, and has to be gone in the end.
const mac = process.platform === "darwin";
const folder = windows ? "C:\\Program Files\\hostedit-timer" : mac ? "/Library/Application Support/hostedit" : "/var/lib/hostedit";
const scriptFile = join(folder, windows ? "expire.ps1" : "expire.sh");
const isSet = () =>
  (windows
    ? spawnSync("schtasks", ["/Query", "/TN", "hostedit-expire"])
    : mac
      ? spawnSync("sudo", ["launchctl", "print", "system/io.github.hostedit.expire"])
      : spawnSync("systemctl", ["is-active", "--quiet", "hostedit-expire.timer"])
  ).status === 0;
const gone = async (what) => {
  for (let i = 0; i < 30 && (isSet() || existsSync(folder)); i++) await new Promise((r) => setTimeout(r, 1000));
  assert.ok(!isSet() && !existsSync(folder), what);
};
assert.ok(!isSet() && !existsSync(folder), "nothing is set while no entry has an end time");

hostedit("add", "10.11.12.61", "later.hostedit.test", "--for", "2h", "--elevate");
assert.ok(isSet());
assert.equal(readFileSync(scriptFile, "utf8"), windows ? windowsScript : mac ? macScript : linuxScript);
if (windows) {
  const acl = spawnSync("icacls", [folder, "/T"], { encoding: "utf8" }).stdout;
  console.log(acl);
  assert.doesNotMatch(acl, /(Users|Everyone|Authenticated Users|INTERACTIVE|runneradmin):.*\((F|M|W|WD|AD|D|DC|GW|GA)[,)]/);
  assert.match(spawnSync("schtasks", ["/Query", "/TN", "hostedit-expire", "/XML"], { encoding: "utf8" }).stdout, /<Command>C:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe<\/Command>/i);
} else {
  // What malware running as this user would try.
  assert.throws(() => writeFileSync(scriptFile, "id"), /EACCES/);
  assert.throws(() => writeFileSync(join(folder, "other.sh"), "id"), /EACCES/);
  assert.equal(statSync(scriptFile).uid, 0);
}
hostedit("enable", "later.hostedit.test", "--until", "never", "--elevate");
await gone("taking the end off takes the timer away");

if (process.platform === "linux") {
  // Where others could swap the script, there's no timer, and that's said.
  assert.equal(spawnSync("sudo", ["chmod", "o+w", "/var/lib"]).status, 0);
  const refused = run("enable", "later.hostedit.test", "--for", "2h", "--elevate");
  assert.equal(spawnSync("sudo", ["chmod", "o-w", "/var/lib"]).status, 0);
  assert.equal(refused.status, 5);
  assert.ok(!isSet() && !existsSync(folder));
}

// And the real thing: it ends by itself, and the other entry keeps going until it's removed.
hostedit("set", "10.11.12.61", "later.hostedit.test", "--for", "3h", "--elevate");
hostedit("add", "10.11.12.62", "short.hostedit.test", "--for", "1m", "--note", `it's $(id) \`id\` "x"`, "--elevate");
assert.equal(await resolve("short.hostedit.test"), "10.11.12.62");
const status = (name) => JSON.parse(spawnSync(program, [...script, "list", name, "--json"], { encoding: "utf8" }).stdout)[0].status;
const began = Date.now();
while (status("short.hostedit.test") === "active" && Date.now() - began < 180_000) await new Promise((r) => setTimeout(r, 1000));
console.log(`turned off after ${Math.round((Date.now() - began) / 1000)} seconds`);
assert.equal(status("short.hostedit.test"), "disabled");
assert.equal(doctor("short.hostedit.test").entry, "problem");
assert.equal(status("later.hostedit.test"), "active");
assert.ok(isSet(), "the other one is still to come");
hostedit("remove", "later.hostedit.test", "--elevate");
await gone("no end time is left");
assert.equal(permissions(), before);

// The script takes everything away by itself when the last one ends.
hostedit("add", "10.11.12.63", "last.hostedit.test", "--for", "1m", "--elevate");
for (const start = Date.now(); status("last.hostedit.test") === "active" && Date.now() - start < 180_000; ) await new Promise((r) => setTimeout(r, 1000));
assert.equal(status("last.hostedit.test"), "disabled");
await gone("the script cleans up after the last one");

const backups = JSON.parse(hostedit("backups", "--json"));
hostedit("restore", backups.at(-1).name, "--elevate");
assert.deepEqual(readFileSync(path), original);
assert.equal(permissions(), before);
console.log("The real hosts file was changed, resolved, and put back byte for byte.");
