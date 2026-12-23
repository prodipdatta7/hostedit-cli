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
  return { dir, file, env, run, read: () => fs.readFileSync(file, "utf8"), others: () => fs.readdirSync(dir).filter((n) => n !== "hosts") };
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

test("list says what state each entry is in, and stays plain when piped", (t) => {
  const s = sandbox(t, "127.0.0.1 a # note\n1.1.1.1 b\n2.2.2.2 b\n# 10.0.0.1 c\n# just words\n");
  const rows = JSON.parse(s.run("list", "--json").out);
  assert.deepEqual(rows.map((r: { status: string }) => r.status), ["active", "active", "problem", "disabled"]);
  assert.deepEqual(rows[0], { line: 1, status: "active", ip: "127.0.0.1", hosts: ["a"], pointsTo: "this computer", comment: "note" });
  assert.equal(JSON.parse(s.run("list", "--active", "--json").out).length, 3);
  assert.equal(s.run("list", "note").out, "127.0.0.1  a  # note\n");
  assert.doesNotMatch(s.run("list").out, /[│\x1b]/);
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
  for (const args of [["add", "1.1.1.1"], ["frobnicate"], ["constructor"], ["list", "--force"], ["check", "x"], ["add", "1.1.1.1", "*.test"], ["add", "1.1.1.1", "a", "--nope"]]) {
    const r = s.run(...args);
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.err, /^hostedit: /);
    assert.doesNotMatch(r.err, /\n\s+at /);
  }
  assert.match(s.run("add", "a.test", "1.1.1.1").err, /address goes first/);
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
  assert.match(r.err, /--elevate/);
  assert.deepEqual(s.others(), []);
});

test("a read-only file on Windows is reported as such", { skip: process.platform !== "win32" }, (t) => {
  const s = sandbox(t);
  fs.chmodSync(s.file, 0o444);
  const r = s.run("add", "1.1.1.1", "a");
  assert.equal(r.code, 3);
  assert.match(r.err, /attrib -r/);
});
