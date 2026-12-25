/** Runs the real program, always on a throwaway file and never on the real hosts file. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

// HOSTEDIT_PROGRAM runs the same tests against a standalone program.
const BUILT = process.env["HOSTEDIT_PROGRAM"];
const PROGRAM = BUILT ? resolve(BUILT) : process.execPath;
const SCRIPT = BUILT ? [] : [fileURLToPath(new URL("../src/cli.ts", import.meta.url))];

function sandbox(t: TestContext, content = "127.0.0.1 localhost\n") {
  const dir = fs.mkdtempSync(join(tmpdir(), "hostedit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "hosts");
  fs.writeFileSync(file, content);
  const env = { ...process.env, HOSTEDIT_ELEVATE: "" };
  const run = (...args: string[]) => {
    const r = spawnSync(PROGRAM, [...SCRIPT, ...args, "--file", file], { encoding: "utf8", env });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  // When an entry was turned on is different every time, so only the test for that looks at it.
  const read = () => fs.readFileSync(file, "utf8").replace(/ # (@\S+ )?\(since [\d: Z-]+\)( ?)(.*)/g, (_, alias = "", gap, note) => (alias || note ? ` # ${alias}${note}`.trimEnd() : ""));
  return { dir, file, env, run, read, others: () => fs.readdirSync(dir).filter((n) => n !== "hosts") };
}

test("says which version it is", () => {
  const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(spawnSync(PROGRAM, [...SCRIPT, "--version"], { encoding: "utf8" }).stdout, `${version}\n`);
});

test("a standalone program ignores NODE_OPTIONS", { skip: !BUILT }, (t) => {
  // It would otherwise let a variable load code into a run with administrator rights.
  const s = sandbox(t);
  const trap = join(s.dir, "trap.cjs");
  fs.writeFileSync(trap, 'console.log("loaded");');
  const env = { ...s.env, NODE_OPTIONS: `--require "${trap.replaceAll("\\", "/")}"` };
  assert.match(spawnSync(process.execPath, ["-e", ""], { encoding: "utf8", env }).stdout, /loaded/, "the trap works on Node itself");
  assert.doesNotMatch(spawnSync(PROGRAM, ["path"], { encoding: "utf8", env }).stdout, /loaded/);
});

test("add, set, disable, enable and remove from end to end", (t) => {
  const s = sandbox(t);
  assert.equal(s.run("add", "10.0.0.1", "api.test", "web.test", "-c", "dev").code, 0);
  assert.equal(s.read(), "127.0.0.1 localhost\n10.0.0.1 api.test # dev\n10.0.0.1 web.test # dev\n");
  assert.equal(s.run("add", "10.0.0.2", "api.test").code, 1);
  assert.equal(s.run("set", "10.0.0.2", "api.test").code, 0);
  assert.equal(s.run("disable", "web.test").code, 0);
  assert.equal(s.read(), "127.0.0.1 localhost\n10.0.0.2 api.test # dev\n# 10.0.0.1 web.test # dev\n");
  assert.equal(JSON.parse(s.run("list", "--json").out).length, 3);
  assert.equal(s.run("enable", "web.test").code, 0);
  assert.equal(s.run("rm", "web.test", "api.test").code, 0);
  assert.equal(s.read(), "127.0.0.1 localhost\n");
  assert.ok(!s.others().some((n) => n.endsWith(".lock")));
});

test("notes can be added, changed and taken off", (t) => {
  const s = sandbox(t, "127.0.0.1 a.test\n# 10.0.0.1 off.test\n");
  assert.equal(s.run("note", "a.test", "shop project").code, 0);
  assert.equal(s.run("note", "off.test", "two", "words").code, 0);
  assert.equal(s.read(), "127.0.0.1 a.test # shop project\n# 10.0.0.1 off.test # two words\n");
  assert.equal(s.run("add", "127.0.0.1", "a.test", "--note", "new").code, 0);
  assert.equal(s.run("note", "off.test", "--note=--dashes").code, 0);
  assert.equal(s.read(), "127.0.0.1 a.test # new\n# 10.0.0.1 off.test # --dashes\n");
  assert.equal(s.run("note", "a.test", "--clear").code, 0);
  assert.equal(s.run("restore").code, 0);
  assert.match(s.read(), /a\.test # new/);
  for (const args of [["note"], ["note", "a.test"], ["note", "a.test", " "], ["note", "a.test", "x", "--clear"], ["note", "a.test", "x", "-c", "y"], ["note", "a.test", "x\ny"], ["add", "1.1.1.1", "b", "-c", "x", "--note", "y"]]) {
    assert.equal(s.run(...args).code, 2, args.join(" "));
  }
});

test("list says what state each entry is in, and stays plain when piped", (t) => {
  const s = sandbox(t, "127.0.0.1 a # note\n1.1.1.1 b\n2.2.2.2 b\n# 10.0.0.1 c\n# just words\n");
  const rows = JSON.parse(s.run("list", "--json").out);
  assert.deepEqual(rows.map((r: { status: string }) => r.status), ["active", "active", "problem", "disabled"]);
  assert.deepEqual(rows[0], { line: 1, status: "active", ip: "127.0.0.1", hosts: ["a"], pointsTo: "this computer", alias: null, comment: "note", profile: null, project: null, startedAt: null, expiresAt: null });
  assert.equal(JSON.parse(s.run("list", "--active", "--json").out).length, 3);
  assert.equal(s.run("list", "note").out, "127.0.0.1  a  # note\n");
  assert.doesNotMatch(s.run("list").out, /[│\x1b]/);
});

test("an entry keeps the time it was turned on", (t) => {
  const s = sandbox(t, "127.0.0.1 localhost\n1.1.1.1 by-hand.test\n# hostedit:profile dev\n# 2.2.2.2 dev.test\n# hostedit:end\n");
  const raw = () => fs.readFileSync(s.file, "utf8");
  const at = (...args: string[]) => assert.equal(s.run(...args).code, 0, args.join(" "));
  at("add", "10.0.0.1", "a.test", "-c", "Café", "--alias", "a", "--now", "2026-01-02T03:04:59Z");
  assert.match(raw(), /^10\.0\.0\.1 a\.test # @a \(since 2026-01-02 03:04Z\) Café$/m);
  at("note", "a", "changed");
  at("alias", "a", "b");
  at("add", "10.0.0.1", "a.test", "-c", "again");
  at("disable", "b");
  assert.match(raw(), /^# 10\.0\.0\.1 a\.test # @b \(since 2026-01-02 03:04Z\) again$/m);
  const row = (host: string) => JSON.parse(s.run("list", "--json").out).find((r: { hosts: string[] }) => r.hosts.includes(host));
  assert.deepEqual([row("a.test").startedAt, row("a.test").comment, row("a.test").alias], [null, "again", "b"]);
  at("enable", "again", "--now", "2026-01-03T00:00Z");
  assert.equal(row("a.test").startedAt, "2026-01-03T00:00:00.000Z");
  at("set", "10.0.0.2", "b", "--now", "2026-01-04T00:00Z");
  assert.equal(row("a.test").startedAt, "2026-01-04T00:00:00.000Z");
  at("use", "dev", "--now", "2026-01-05T00:00Z");
  assert.equal(row("dev.test").startedAt, "2026-01-05T00:00:00.000Z");
  assert.match(raw(), /^1\.1\.1\.1 by-hand\.test$/m, "nothing is made up for an entry made by hand");
  assert.equal(s.run("add", "1.2.3.4", "x.test", "--now", "nonsense").code, 2);
  assert.equal(s.run("note", "a.test", "(since 2026-01-02 03:04Z) x").code, 2);
});

test("an entry can be given an end time, moved and taken off again", (t) => {
  const s = sandbox(t, "127.0.0.1 localhost\n1.1.1.1 one.test two.test # both\n# 2.2.2.2 off.test\n");
  const now = ["--now", "2026-01-02T03:04Z"];
  const line = (host: string) => fs.readFileSync(s.file, "utf8").split("\n").find((l) => l.split("#")[l.startsWith("#") ? 1 : 0]!.includes(host));
  const at = (...args: string[]) => {
    const r = s.run(...args, ...now);
    assert.equal(r.code, 0, args.join(" ") + r.err);
    return r.out;
  };
  assert.match(at("add", "10.0.0.1", "a.test", "--for", "2h", "--alias", "a", "-c", "x"), /isn't the hosts file the computer uses/);
  assert.equal(line("a.test"), "10.0.0.1 a.test # @a (since 2026-01-02 03:04Z, until 2026-01-02 05:04Z) x");
  at("enable", "a", "--until", "2026-01-05T00:00Z");
  assert.match(line("a.test")!, /@a \(since 2026-01-02 03:04Z, until 2026-01-05 00:00Z\) x/);
  at("set", "10.0.0.2", "a.test", "--for", "1w");
  assert.match(line("a.test")!, /^10\.0\.0\.2 .*until 2026-01-09 03:04Z/);
  at("enable", "a", "--until", "never");
  assert.equal(line("a.test"), "10.0.0.2 a.test # @a (since 2026-01-02 03:04Z) x");
  // Only the name that was asked for ends, not the others on its line.
  at("add", "1.1.1.1", "one.test", "--for", "30m");
  assert.equal(line("two.test"), "1.1.1.1 two.test # both");
  assert.equal(line("one.test"), "1.1.1.1 one.test # (until 2026-01-02 03:34Z) both");
  at("enable", "off.test", "--for", "1d");
  assert.equal(line("off.test"), "2.2.2.2 off.test # (since 2026-01-02 03:04Z, until 2026-01-03 03:04Z)");
  at("add", "3.3.3.3", "p.test", "--profile", "dev", "--for", "1d");
  assert.match(line("p.test")!, /^# 3\.3\.3\.3 p\.test # \(until /);
  // Long over by now, and there's no timer for this file.
  const check = s.run("check");
  assert.equal(check.code, 1);
  assert.match(check.out, /one\.test should have ended .*hostedit disable one\.test/);
  assert.equal(JSON.parse(s.run("list", "one.test", "--json").out)[0].expiresAt, "2026-01-02T03:34:00.000Z");

  const before = s.read();
  for (const wrong of [["--for", "2"], ["--for", "0h"], ["--for", "soon"], ["--until", "2026-02-31"], ["--until", "2026-13-01"], ["--until", "2025-01-01"], ["--until", "2027-01-01 25:00"], ["--for", "1h", "--until", "2027-01-01"]]) {
    assert.equal(s.run("enable", "a.test", ...wrong, ...now).code, 2, wrong.join(" "));
  }
  assert.match(s.run("add", "127.0.0.1", "localhost", "--for", "1h").err, /set an end time for it unless you add --force/);
  assert.equal(s.read(), before);
});

test("a block list with 150,000 entries works", async (t) => {
  const lines = Array.from({ length: 150_000 }, (_, i) => `0.0.0.0 ads${i}.test\n`).join("");
  // Each command gets a file of its own, so they can run side by side.
  const run = (...args: string[]) => {
    const s = sandbox(t, lines);
    return new Promise<{ code: number | null; out: string; err: string; file: string }>((done) => {
      const p = spawn(PROGRAM, [...SCRIPT, ...args, "--file", s.file], { env: s.env });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => done({ code, out, err, file: s.read() }));
    });
  };
  const [list, json, check, add, remove] = await Promise.all([
    run("list"),
    run("list", "--json"),
    run("check"),
    run("add", "127.0.0.1", "api.test"),
    run("remove", "ads149999.test"),
  ]);
  for (const r of [list, json, check, add, remove]) assert.equal(r.code, 0, r.err);
  assert.equal(list.out.trim().split("\n").length, 150_000);
  assert.equal(JSON.parse(json.out).length, 150_000);
  assert.equal(add.file, `${lines}127.0.0.1 api.test\n`);
  assert.equal(remove.file, lines.replace("0.0.0.0 ads149999.test\n", ""));
});

test("when one of several names is refused, none is written", (t) => {
  const s = sandbox(t, "1.1.1.1 b\n");
  assert.equal(s.run("add", "2.2.2.2", "a", "b").code, 1);
  assert.equal(s.read(), "1.1.1.1 b\n");
  assert.deepEqual(s.others(), []);
});

test("a dry run and a change that isn't needed leave no trace", (t) => {
  const s = sandbox(t);
  assert.match(s.run("add", "1.1.1.1", "a", "-n").out, /\+ 1\.1\.1\.1 a/);
  assert.match(s.run("add", "127.0.0.1", "localhost").out, /Nothing to change/);
  assert.equal(s.read(), "127.0.0.1 localhost\n");
  assert.deepEqual(s.others(), []);
});

test("restore undoes, redoes and goes further back", (t) => {
  const s = sandbox(t, "original\r\n");
  s.run("add", "1.1.1.1", "a");
  s.run("add", "2.2.2.2", "b");
  assert.equal(s.run("restore").code, 0);
  assert.equal(s.read(), "original\r\n1.1.1.1 a\r\n");
  assert.equal(s.run("restore").code, 0);
  assert.match(s.read(), /2\.2\.2\.2 b/);
  const all = JSON.parse(s.run("backups", "--json").out);
  assert.equal(s.run("restore", all.at(-1).name).code, 0);
  assert.equal(s.read(), "original\r\n");
  assert.equal(s.run("restore", "../../etc/passwd").code, 1);
});

test("restore works over a damaged file", (t) => {
  const s = sandbox(t);
  s.run("add", "1.1.1.1", "a");
  fs.writeFileSync(s.file, Buffer.alloc(200));
  assert.equal(s.run("add", "1.1.1.1", "b").code, 1);
  assert.equal(s.run("restore").code, 0);
  assert.equal(s.read(), "127.0.0.1 localhost\n");
});

test("old backups are trimmed but the first one stays", (t) => {
  const s = sandbox(t, "first\n");
  for (let i = 0; i < 25; i++) fs.writeFileSync(join(s.dir, `hosts.hostedit-202001${String(i + 1).padStart(2, "0")}T000000000Z.bak`), `${i}\n`);
  fs.writeFileSync(join(s.dir, "hosts.bak"), "not ours");
  s.run("add", "1.1.1.1", "a");
  const left = s.others().filter((n) => n.includes("hostedit-")).sort();
  assert.equal(left.length, 21);
  assert.match(left[0]!, /20200101/);
  assert.ok(s.others().includes("hosts.bak"));
});

test("names the computer relies on need --force", (t) => {
  const s = sandbox(t);
  assert.equal(s.run("remove", "localhost").code, 1);
  assert.equal(s.run("set", "10.0.0.1", "localhost").code, 1);
  assert.equal(s.read(), "127.0.0.1 localhost\n");
  assert.equal(s.run("remove", "localhost", "--force").code, 0);
});

test("wrong usage is exit code 2 and explains itself", (t) => {
  const s = sandbox(t);
  assert.match(s.run().err, /^hostedit: edit this computer's hosts file/, "without a terminal it shows the help");
  assert.equal(s.run().code, 2);
  assert.equal(s.run("__switch", "-1").code, 2, "only hostedit itself uses this");
  for (const args of [["add", "1.1.1.1"], ["frobnicate"], ["constructor"], ["list", "--force"], ["check", "x"], ["add", "1.1.1.1", "*.test"], ["add", "1.1.1.1", "a", "--nope"]]) {
    const r = s.run(...args);
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.err, /^hostedit: /);
    assert.doesNotMatch(r.err, /\n\s+at /);
  }
  assert.match(s.run("add", "a.test", "1.1.1.1").err, /address goes first/);
});

test("profiles from end to end", (t) => {
  const s = sandbox(t, "127.0.0.1 localhost\n127.0.0.1 api.test # mine\n");
  const json = (...args: string[]) => JSON.parse(s.run(...args, "--json").out);
  assert.equal(json("profile", "move", "local", "api.test").note, null);
  const added = s.run("add", "10.0.0.5", "api.test", "-p", "Staging");
  assert.equal(added.code, 0);
  assert.match(added.out, /Note: Profile staging is off.*hostedit use staging/);
  const local = s.read();
  assert.equal(local, "127.0.0.1 localhost\n# hostedit:profile local\n127.0.0.1 api.test # mine\n# hostedit:end\n# hostedit:profile staging\n# 10.0.0.5 api.test\n# hostedit:end\n");
  assert.deepEqual(json("profile", "list"), [{ name: "local", status: "on", entries: 1 }, { name: "staging", status: "off", entries: 1 }]);

  assert.equal(s.run("use", "staging", "-n").code, 0);
  assert.equal(s.read(), local);
  assert.equal(json("use", "staging").changed, true);
  const active = json("list", "--active").filter((r: { profile: string | null }) => r.profile);
  assert.deepEqual(active.map((r: { ip: string; profile: string }) => [r.ip, r.profile]), [["10.0.0.5", "staging"]]);
  assert.equal(json("profile", "show", "local").length, 1);
  assert.match(s.run("list").out, /10\.0\.0\.5 +api\.test {2}\[staging\]/);

  assert.match(s.run("note", "api.test", "x").err, /Try: hostedit note api\.test x --profile local .*\nTry: hostedit note api\.test x --profile staging /);
  assert.equal(s.run("note", "api.test", "x", "-p", "staging").code, 0);
  assert.equal(s.run("restore").code, 0);
  assert.equal(s.run("use", "local").code, 0);
  assert.equal(s.read(), local);
  assert.equal(s.run("restore").code, 0);
  assert.match(s.run("use", "stagin").err, /Try: hostedit use staging /);
  assert.equal(s.run("use", "--none").code, 0);
  assert.equal(json("list", "--active").length, 1);
  assert.equal(s.run("profile", "delete", "staging").code, 0);
  assert.doesNotMatch(s.read(), /staging/);

  for (const args of [["use"], ["use", "a", "--none"], ["use", "a b"], ["profile"], ["profile", "lst"], ["profile", "move", "x"], ["profile", "delete"], ["profile", "delete", "x", "--ip", "1.1.1.1"], ["add", "1.1.1.1", "a", "-p", "bad name"]]) {
    assert.equal(s.run(...args).code, 2, args.join(" "));
  }
});

/** Runs in a folder, as project files are looked for from there. */
function inFolder(s: ReturnType<typeof sandbox>, cwd: string) {
  return (...args: string[]) => {
    const r = spawnSync(PROGRAM, [...SCRIPT, ...args, "--file", s.file], { encoding: "utf8", env: s.env, cwd });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
}

test("a project's entries from end to end", (t) => {
  const s = sandbox(t);
  const repo = join(s.dir, "repo");
  fs.mkdirSync(join(repo, "src"), { recursive: true });
  fs.mkdirSync(join(repo, ".git"));
  const run = inFolder(s, repo);
  assert.equal(run("add", "127.0.0.1", "shop.test", "api.shop.test", "--profile", "shop", "-c", "Café").code, 0);
  assert.equal(run("export", "shop", "--dry-run").code, 0);
  assert.ok(!fs.existsSync(join(repo, ".hostedit")));
  assert.equal(run("export", "shop").code, 0);
  assert.match(run("export", "shop").err, /already a \.hostedit file here[^]*Try: hostedit export shop --force/);
  assert.equal(run("export", "shop", "--force").code, 0);
  assert.equal(run("profile", "delete", "shop").code, 0);
  assert.equal(s.read(), "127.0.0.1 localhost\n");

  // From here on it's someone else, in a folder inside the project.
  const there = inFolder(s, join(repo, "src"));
  const asked = there("apply");
  assert.equal(asked.code, 1);
  assert.match(asked.err, /nobody is here to answer[^]*Try: hostedit apply --yes/);
  assert.equal(s.read(), "127.0.0.1 localhost\n");
  assert.match(there("doctor", "shop.test").out, /hostedit apply/);
  assert.equal(there("apply", "--check").code, 1);
  assert.equal(there("apply", "--yes").code, 0);
  assert.equal(s.read(), "127.0.0.1 localhost\n# hostedit:project shop\n127.0.0.1 shop.test # Café\n127.0.0.1 api.shop.test # Café\n# hostedit:project-end\n");
  assert.match(fs.readFileSync(s.file, "utf8"), /shop\.test # \(since [^)]+\) Café\n/);
  assert.equal(there("apply", "--check").code, 0);
  assert.equal(JSON.parse(there("apply", "--yes", "--json").out).changed, false);
  const rows = JSON.parse(there("list", "--json").out);
  assert.deepEqual(rows.map((r: { project: string | null }) => r.project), [null, "shop", "shop"]);
  assert.equal(there("disable", "shop.test").code, 0);
  const check = JSON.parse(there("apply", "--check", "--json").out);
  assert.deepEqual([check.project, check.applied, check.diff.length], ["shop", false, 2]);
  assert.equal(there("unapply").code, 0);
  assert.equal(s.read(), "127.0.0.1 localhost\n");
  assert.equal(there("unapply").code, 0);
  assert.equal(there("unapply", "shop").code, 1);
  // Named from anywhere.
  assert.equal(s.run("apply", repo, "--yes").code, 0);
  assert.equal(s.run("unapply", "shop").code, 0);
  assert.equal(s.read(), "127.0.0.1 localhost\n");
  assert.equal(s.run("apply", join(s.dir, "nowhere")).code, 1);
});

test("a hostile project file changes nothing", (t) => {
  const s = sandbox(t);
  const before = s.read();
  const run = inFolder(s, s.dir);
  const file = join(s.dir, ".hostedit");
  for (const line of ["6.6.6.6 bank.test", "127.0.0.1 localhost", "<html>", "127.0.0.1 a.test # \x1b[2K", "127.0.0.1 a.test # \u202e"]) {
    fs.writeFileSync(file, `# hostedit:project evil\n127.0.0.1 fine.test\n${line}\n`);
    const r = run("apply", "--yes");
    assert.equal(r.code, 1, line);
    assert.doesNotMatch(r.err + r.out, /[\x1b\u202e]/, line);
    assert.equal(s.read(), before, line);
  }
  assert.deepEqual(s.others(), [".hostedit"]);

  fs.writeFileSync(file, "# hostedit:project evil\n6.6.6.6 bank.test\n");
  assert.match(run("apply", "--yes").err, /addresses on the internet:\s+6\.6\.6\.6 bank\.test/);
  assert.match(run("apply", "--yes", "--force").err, /no --force option/);
  // The run with administrator rights is told what was agreed to, so swapping the file while the prompt is open does nothing.
  const agreed = "0".repeat(64);
  assert.equal(run("apply", "--yes", "--allow-public", "--result", agreed).code, 4);
  assert.equal(s.read(), before);
  assert.equal(run("apply", "--yes", "--allow-public").code, 0);
  assert.match(s.read(), /6\.6\.6\.6 bank\.test/);
});

test("at a terminal, apply shows everything and asks", { skip: process.platform !== "linux" }, async (t) => {
  const s = sandbox(t);
  const before = s.read();
  const command = [PROGRAM, ...SCRIPT, "apply", s.dir, "--file", s.file].map((w) => `'${w}'`).join(" ");
  const ask = (line: string, input: string) => {
    fs.writeFileSync(s.file, before);
    fs.writeFileSync(join(s.dir, ".hostedit"), `# hostedit:project shop\n${line}\n`);
    return new Promise<{ code: number | null; out: string }>((done) => {
      const p = spawn("script", ["-qec", command, "/dev/null"], { env: { ...s.env, NO_COLOR: "1" } });
      let out = "";
      p.stdout.on("data", (chunk) => {
        const seen = /\[y\/n\] /i.test(out);
        out += chunk;
        if (!seen && /\[y\/n\] /i.test(out)) p.stdin.write(input);
      });
      p.on("close", (code) => done({ code, out }));
    });
  };
  const yes = await ask("127.0.0.1 a.test", "\n");
  assert.match(yes.out, /Project shop, from [^]*\+ 127\.0\.0\.1 a\.test[^]*Make this change\? \[Y\/n\]/);
  assert.equal(yes.code, 0);
  assert.match(s.read(), /127\.0\.0\.1 a\.test/);
  for (const answer of ["n\n", "\x03", "\x04"]) {
    assert.equal((await ask("127.0.0.1 a.test", answer)).code, 1, JSON.stringify(answer));
    assert.equal(s.read(), before);
  }
  // If the hosts file changes while the question is open, the yes was for something else, so it asks again.
  fs.writeFileSync(s.file, before);
  const again = await new Promise<{ code: number | null; out: string }>((done) => {
    const p = spawn("script", ["-qec", command, "/dev/null"], { env: { ...s.env, NO_COLOR: "1" } });
    let out = "";
    let answered = 0;
    p.stdout.on("data", (chunk) => {
      out += chunk;
      const asked = out.split("[Y/n] ").length - 1;
      if (asked <= answered) return;
      answered = asked;
      if (asked === 1) fs.writeFileSync(s.file, `1.1.1.1 other.test\n${before}`);
      p.stdin.write(asked === 1 ? "y\n" : "n\n");
    });
    p.on("close", (code) => done({ code, out }));
  });
  assert.equal(again.out.split("Make this change?").length - 1, 2);
  assert.equal(again.code, 1);
  assert.equal(s.read(), `1.1.1.1 other.test\n${before}`);
  // Enter isn't enough for an address on the internet.
  const open = await ask("6.6.6.6 bank.test", "\n");
  assert.match(open.out, /addresses on the internet[^]*6\.6\.6\.6 bank\.test[^]*\[y\/N\]/);
  assert.equal(open.code, 1);
  assert.equal(s.read(), before);
  assert.equal((await ask("6.6.6.6 bank.test", "y\n")).code, 0);
  assert.match(s.read(), /6\.6\.6\.6 bank\.test/);
});

test("an entry can be named by its alias or its note", (t) => {
  const s = sandbox(t, "127.0.0.1 localhost\n127.0.0.1 riqs.test # RIQS project\n1.1.1.1 a.test b.test # shop\n# 2.2.2.2 c.test # shop\n");
  const start = s.read();
  const json = (...args: string[]) => JSON.parse(s.run(...args, "--json").out);
  assert.equal(s.run("alias", "riqs.test", "RIQS").code, 0);
  assert.match(s.read(), /^127\.0\.0\.1 riqs\.test # @riqs RIQS project$/m);
  assert.deepEqual(json("list", "riqs").map((r: { alias: string; comment: string }) => [r.alias, r.comment]), [["riqs", "RIQS project"]]);
  assert.match(s.run("list").out, /riqs\.test {2}@riqs {2}# RIQS project/);

  assert.equal(s.run("disable", "riqs").code, 0);
  assert.equal(s.run("enable", "riqs PROJECT").code, 0);
  assert.equal(s.run("set", "10.0.0.9", "riqs").code, 0);
  assert.match(s.read(), /^10\.0\.0\.9 riqs\.test # @riqs RIQS project$/m);
  assert.equal(json("doctor", "riqs").host, "riqs.test");
  assert.equal(s.run("set", "127.0.0.1", "RIQS project").code, 0);

  const shared = s.run("disable", "shop");
  assert.equal(shared.code, 1);
  assert.match(shared.err, /2 entries have the note "shop":\n {2}line 3: 1\.1\.1\.1 a\.test b\.test\n {2}line 4: 2\.2\.2\.2 c\.test/);
  assert.equal(s.run("note", "riqs", "new words").code, 0);
  assert.equal(s.run("note", "riqs", "RIQS project").code, 0);
  assert.equal(s.run("alias", "riqs", "--clear").code, 0);
  assert.equal(s.read(), start);

  assert.equal(s.run("add", "9.9.9.9", "x.test", "--alias", "x", "-p", "staging").code, 0);
  assert.match(s.run("set", "9.9.9.8", "x").out, /Profile staging is off, so x isn't in effect yet/);
  assert.match(s.run("enable", "x").err, /hostedit use staging/);
  assert.equal(s.run("profile", "move", "staging", "RIQS project").code, 0);
  assert.equal(json("profile", "show", "staging").length, 2);

  for (const args of [["alias", "a.test"], ["alias", "a.test", "x y"], ["alias", "a.test", "b", "c"], ["alias", "a.test", "localhost"], ["alias", "a", "a.test"], ["alias", "a.test", "b", "--clear"], ["add", "1.1.1.1", "q", "r", "--alias", "z"], ["note", "a.test", "@john said so"], ["disable", " "], ["disable", "http://a.test"]]) {
    assert.equal(s.run(...args).code, 2, args.join(" "));
  }
  for (const args of [["add", "1.1.1.1", "x"], ["alias", "a.test", "x"], ["alias", "x", "a"], ["remove", "no such note"], ["remove", "x", "--ip", "1.1.1.1"]]) {
    const before = s.read();
    if (args[2] !== "a") assert.equal(s.run(...args).code, 1, args.join(" "));
    assert.equal(s.read(), before);
  }
});

test("an alias or note is no way around the protected names", (t) => {
  const s = sandbox(t, "127.0.0.1 localhost # @me loop\n");
  for (const args of [["remove", "me"], ["disable", "loop"], ["set", "10.0.0.1", "me"]]) {
    assert.match(s.run(...args).err, /--force/, args.join(" "));
  }
  assert.equal(s.read(), "127.0.0.1 localhost # @me loop\n");
  assert.equal(s.run("disable", "me", "--force").code, 0);
});

test("switching profiles can't quietly redirect names the computer relies on", (t) => {
  const content = "127.0.0.1 localhost\n# hostedit:profile bad\n# 10.0.0.1 localhost.localdomain\n# hostedit:end\n";
  const s = sandbox(t, content);
  assert.match(s.run("use", "bad").err, /--force/);
  assert.equal(s.run("profile", "move", "x", "localhost", "-n").code, 0);
  assert.equal(s.read(), content);
  assert.equal(s.run("use", "bad", "--force").code, 0);
});

test("a mistyped command or option gets a suggestion, and nothing runs", (t) => {
  const s = sandbox(t);
  assert.match(s.run("ad", "1.1.1.1", "a").err, /no command "ad"\.\nTry: hostedit add 1\.1\.1\.1 a /);
  assert.match(s.run("list", "--jsno").err, /'--jsno'\.\nTry: hostedit list --json /);
  assert.match(s.run("frobnicate").err, /hostedit --help/);
  assert.doesNotMatch(s.run("frobnicate").err, /Try:/);
  assert.equal(s.read(), "127.0.0.1 localhost\n");
});

test("every command that an error suggests works", (t) => {
  const content = "127.0.0.1 localhost\n1.1.1.1 api.test # @api shop\n# 2.2.2.2 off.test # shop\n# hostedit:profile staging\n# 3.3.3.3 api.test\n# 3.3.3.3 only.test\n# hostedit:end\n";
  const cases: [string[], number][] = [
    [["enabel", "off.test"], 1],
    [["enable", "of.test"], 1],
    [["disable", "ap"], 1],
    [["disable", "shop"], 2],
    [["note", "api.test", "it's new & shiny"], 2],
    [["set", "api", "9.9.9.9"], 1],
    [["add", "9.9.9.9", "api.test", "-c", "why not"], 1],
    [["add", "9.9.9.9", "api"], 1],
    [["alias", "short", "off.test"], 1],
    [["remove", "off.test"], 1],
    [["enable", "only.test"], 1],
    [["profile", "shw", "staging"], 1],
    [["use", "stagng"], 1],
    [["enable", "off.test", "--forse"], 1],
    [["use", "staging", "--al"], 0],
    [["disable", "api", "--dry-rn"], 1],
    [["note", "api", ""], 1],
    // Left unfinished, so these are examples.
    [["enable"], 1],
    [["use"], 1],
    [["add"], 1],
    [["set", "9.9.9.9"], 1],
    [["note", "api"], 1],
    [["alias", "off.test"], 1],
  ];
  for (const [args, count] of cases) {
    // api.test clashes with the profile, which "use" rightly refuses, so that's left out where it's suggested.
    const file = args[0] === "use" || args[1] === "only.test" ? content.replace("# 3.3.3.3 api.test\n", "") : content;
    const s = sandbox(t, file);
    const failed = s.run(...args, "--json");
    assert.notEqual(failed.code, 0, args.join(" "));
    assert.equal(s.read(), file);
    const { suggestions } = JSON.parse(failed.out);
    assert.equal(suggestions.length, count, `${args.join(" ")}: ${suggestions.join(" | ")}`);
    for (const line of suggestions) {
      fs.writeFileSync(s.file, file);
      const words = [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m: RegExpMatchArray) => m[1] ?? m[2] ?? m[3]!);
      const r = spawnSync(PROGRAM, [...SCRIPT, ...words.slice(1)], { encoding: "utf8", env: s.env });
      // Adding a host that is there already is fine too.
      assert.equal(r.status, args[0] === "add" && args.length === 1 ? 1 : 0, `${line}\n${r.stderr}`);
    }
  }
});

test("--json reports changes, dry runs and errors", (t) => {
  const s = sandbox(t);
  const json = (...args: string[]) => {
    const r = s.run(...args, "--json");
    return { code: r.code, ...JSON.parse(r.out) };
  };
  const diff = [{ sign: "+", line: 2, text: "10.0.0.1 a.test # (since 2026-01-02 03:04Z) é" }];
  const dry = json("add", "10.0.0.1", "a.test", "--now", "2026-01-02T03:04Z", "-c", "é", "-n");
  assert.deepEqual(dry, { code: 0, ok: true, changed: false, dryRun: true, path: s.file, restored: null, backup: null, diff, note: null });
  const added = json("add", "10.0.0.1", "a.test", "--now", "2026-01-02T03:04Z", "-c", "é");
  assert.deepEqual({ ...added, backup: null }, { ...dry, changed: true, dryRun: false });
  assert.ok(s.others().includes(added.backup));
  const again = json("add", "10.0.0.1", "a.test");
  assert.deepEqual([again.ok, again.changed, again.diff], [true, false, []]);
  const restored = json("restore");
  assert.deepEqual([restored.changed, restored.restored], [true, added.backup]);
  assert.deepEqual(json("path"), { code: 0, ok: true, path: s.file });

  // Errors: the exit code is in the output as well, and people still get the message.
  for (const [args, code] of [[["remove", "nope.test"], 1], [["ad"], 2], [["add", "x", "--nope"], 2], [["add", "1.1.1.1", "b", "--expect", "0"], 4]] as const) {
    const r = s.run(...args, "--json");
    const { message, suggestions, ...rest } = JSON.parse(r.out);
    assert.deepEqual({ status: r.code, ...rest }, { status: code, ok: false, code });
    assert.ok(Array.isArray(suggestions));
    assert.ok(r.err.startsWith(`hostedit: ${message}\n`), r.err);
  }
});

test("--json has every changed line, and none for a damaged file", (t) => {
  const s = sandbox(t);
  const names = Array.from({ length: 60 }, (_, i) => `h${i}.test`);
  assert.equal(JSON.parse(s.run("add", "10.0.0.1", ...names, "--json").out).diff.length, 60);
  fs.writeFileSync(s.file, Buffer.alloc(200));
  assert.equal(JSON.parse(s.run("restore", "--json").out).diff, null);
});

test("doctor explains, exits 1 on a problem and changes nothing", (t) => {
  const content = "127.0.0.1 a.test\n# 127.0.0.1 off.test\n";
  const s = sandbox(t, content);
  const good = s.run("doctor", "A.test");
  assert.deepEqual([good.code, good.err], [0, ""]);
  assert.match(good.out, /^ok: a\.test points to 127\.0\.0\.1/);
  const off = s.run("doctor", "off.test");
  assert.equal(off.code, 1);
  assert.match(off.out, /hostedit enable off\.test/);
  assert.equal(JSON.parse(s.run("doctor", "off.test", "--json").out).healthy, false);
  assert.equal(s.run("doctor").code, 2);
  assert.equal(s.run("doctor", "http://a.test").code, 2);
  assert.equal(s.read(), content);
  assert.deepEqual(s.others(), []);
});

test("completion prints a script, and suggestions never fail", (t) => {
  const s = sandbox(t, "127.0.0.1 a.test\n");
  assert.match(spawnSync(PROGRAM, [...SCRIPT, "completion", "bash"], { encoding: "utf8" }).stdout, /complete -o default/);
  assert.equal(spawnSync(PROGRAM, [...SCRIPT, "completion", "cmd"], { encoding: "utf8" }).status, 2);
  const ask = (...words: string[]) => spawnSync(PROGRAM, [...SCRIPT, "__complete", ...words], { encoding: "utf8" });
  assert.equal(ask("remove", "-f", s.file, ".").stdout, "a.test\n");
  const missing = ask("remove", "-f", join(s.dir, "missing"), ".");
  assert.deepEqual([missing.status, missing.stdout, missing.stderr], [0, "", ""]);
});

test("check exits 1 when it finds a problem", (t) => {
  assert.equal(sandbox(t).run("check").code, 0);
  assert.equal(sandbox(t, "1.1.1.1 a\n2.2.2.2 a\n").run("check").code, 1);
});

test("a change planned against older content isn't written", (t) => {
  const s = sandbox(t);
  assert.equal(s.run("add", "1.1.1.1", "a", "--expect", "0".repeat(64)).code, 4);
  assert.equal(s.read(), "127.0.0.1 localhost\n");
});

test("many at once lose nothing", async (t) => {
  const s = sandbox(t);
  const codes = await Promise.all(
    Array.from({ length: 8 }, (_, i) => new Promise((done) => spawn(PROGRAM, [...SCRIPT, "add", "10.0.0.1", `h${i}.test`, "-f", s.file], { env: s.env }).on("exit", done))),
  );
  assert.deepEqual(codes, Array(8).fill(0));
  assert.equal(s.read().trim().split("\n").length, 9);
});

test("a lock left by a process that died is cleared", (t) => {
  const s = sandbox(t);
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  fs.writeFileSync(`${s.file}.hostedit.lock`, String(dead));
  assert.equal(s.run("add", "1.1.1.1", "a").code, 0);
});

test("a symlinked hosts file stays a symlink", { skip: process.platform === "win32" }, (t) => {
  const s = sandbox(t);
  fs.renameSync(s.file, join(s.dir, "real"));
  fs.symlinkSync("real", s.file);
  assert.equal(s.run("add", "1.1.1.1", "a").code, 0);
  assert.ok(fs.lstatSync(s.file).isSymbolicLink());
  assert.match(fs.readFileSync(join(s.dir, "real"), "utf8"), /1\.1\.1\.1 a/);
});

test("without the rights it says how to get them", { skip: process.platform === "win32" || process.getuid?.() === 0 }, (t) => {
  const s = sandbox(t);
  fs.chmodSync(s.file, 0o444);
  const r = s.run("add", "1.1.1.1", "a");
  assert.equal(r.code, 3);
  assert.match(r.err, /Nothing was changed\.\nTry: hostedit add 1\.1\.1\.1 a -e --file /);
  assert.deepEqual(s.others(), []);
});

// Only Linux has a `script` that takes the command this way. It gives hostedit a real terminal.
test("at a terminal it offers to use administrator rights, and no means no", { skip: process.platform !== "linux" || process.getuid?.() === 0 }, async (t) => {
  const s = sandbox(t);
  fs.chmodSync(s.file, 0o444);
  const command = [PROGRAM, ...SCRIPT, "add", "1.1.1.1", "a", "--file", s.file].map((w) => `'${w}'`).join(" ");
  /** Types the answer once the question is there. Sooner, Ctrl+C would reach a program that hasn't started yet. */
  const ask = (input: string, extra = "") =>
    new Promise<{ code: number | null; out: string }>((done) => {
      const p = spawn("script", ["-qec", command + extra, "/dev/null"], { env: { ...s.env, NO_COLOR: "1" } });
      let out = "";
      p.stdout.on("data", (chunk) => {
        const before = out.includes("[Y/n]");
        out += chunk;
        if (!before && out.includes("[Y/n]")) p.stdin.write(input);
      });
      p.on("close", (code) => done({ code, out }));
    });
  for (const answer of ["n\n", "what\n", "\x03", "\x04"]) {
    const r = await ask(answer);
    assert.match(r.out, /The change you asked for\r?\n +\+ 1\.1\.1\.1 a/);
    assert.match(r.out, /administrator rights now\? \[Y\/n\]/);
    assert.match(r.out, /Nothing was changed\.[^]*Try this\r?\n +hostedit add 1\.1\.1\.1 a -e/);
    assert.equal(r.code, 3, JSON.stringify(answer));
  }
  assert.doesNotMatch((await ask("", " --json")).out, /\[Y\/n\]/);
  assert.deepEqual(s.others(), []);
});

test("on its own at a terminal it's a live view, and nothing is written without a yes", { skip: process.platform !== "linux" }, async (t) => {
  const content = "127.0.0.1 localhost\n1.1.1.1 one.test\n# 2.2.2.2 two.test\n";
  const s = sandbox(t, content);
  const command = `stty cols 120 rows 30; exec ${[PROGRAM, ...SCRIPT, "--file", s.file].map((w) => `'${w}'`).join(" ")}`;
  /** Types each text once what it waits for has appeared after the last one. */
  const live = (...steps: [waitFor: RegExp, type: string | (() => string)][]) =>
    new Promise<{ code: number | null; out: string }>((done) => {
      const p = spawn("script", ["-qec", command, "/dev/null"], { env: { ...s.env, NO_COLOR: "1" } });
      let out = "";
      let seen = 0;
      let step = 0;
      p.stdout.on("data", (chunk) => {
        out += chunk;
        while (step < steps.length && steps[step]![0].test(out.slice(seen))) {
          seen = out.length;
          const type = steps[step++]![1];
          p.stdin.write(typeof type === "string" ? type : type());
        }
      });
      p.on("close", (code) => done({ code, out }));
    });
  const DOWN = "\x1b[B";
  const saved = await live([/► │ ● on[^\n]*localhost/, DOWN], [/► │ ● on[^\n]*one\.test/, " "], [/→ off[^\n]*one\.test/, "two"], [/► │ ○ off[^\n]*two\.test/, " "], [/save 2 changes/, "\r"], [/Make this change\? \[Y\/n\] /, "\n"]);
  assert.equal(saved.code, 0, saved.out);
  assert.equal(s.read(), "127.0.0.1 localhost\n# 1.1.1.1 one.test\n2.2.2.2 two.test\n");
  assert.match(saved.out, /\x1b\[\?1049h[^]*\x1b\[\?25h\x1b\[\?1049l[^]*Make this change/, "the screen is put back first");

  for (const last of ["n\n", "\x03", "\x04"]) {
    fs.writeFileSync(s.file, content);
    const no = await live([/► │ ● on[^\n]*localhost/, DOWN], [/► │ ● on[^\n]*one\.test/, " "], [/save 1 change/, "\r"], [/Make this change\? \[Y\/n\] /, last]);
    assert.equal(no.code, 1, JSON.stringify(last));
    assert.equal(s.read(), content);
  }
  const quit = await live([/► │ ● on[^\n]*localhost/, "\x03"]);
  assert.equal(quit.code, 0);
  assert.match(quit.out, /\x1b\[\?1049l/);
  // What was on the screen isn't what's in the file any more.
  const moved = `9.9.9.9 new.test\n${content}`;
  const stale = await live([/► │ ● on[^\n]*localhost/, DOWN], [/► │ ● on[^\n]*one\.test/, " "], [/save 1 change/, () => { fs.writeFileSync(s.file, moved); return "\r"; }]);
  assert.equal(stale.code, 4, stale.out);
  assert.equal(s.read(), moved);
});

test("a read-only file on Windows is reported as such", { skip: process.platform !== "win32" }, (t) => {
  const s = sandbox(t);
  fs.chmodSync(s.file, 0o444);
  const r = s.run("add", "1.1.1.1", "a");
  assert.equal(r.code, 3);
  assert.match(r.err, /attrib -r/);
});
