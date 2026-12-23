// Edits the real hosts file through the built program, so it only runs on a
// throwaway CI machine. `npm test` never touches the real file.
// Give it the path of a standalone program to test that instead of dist.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { readFileSync } from "node:fs";
import { resolve as absolute } from "node:path";
import { fileURLToPath } from "node:url";
import { runElevated } from "../dist/platform.js";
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
  const r = spawnSync(program, [...script, ...args], { encoding: "utf8" });
  console.log(`> hostedit ${args.join(" ")}\n${r.stdout}${r.stderr}`);
  assert.equal(r.status, 0);
  return r.stdout.trim();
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

const backups = JSON.parse(hostedit("backups", "--json"));
hostedit("restore", backups.at(-1).name, "--elevate");
assert.deepEqual(readFileSync(path), original);
assert.equal(permissions(), before);
console.log("The real hosts file was changed, resolved, and put back byte for byte.");
