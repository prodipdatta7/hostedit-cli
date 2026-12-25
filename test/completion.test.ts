/** The suggestions, and then the real thing in every shell this machine has. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { complete, NAMES, script } from "../src/completion.ts";
import { parse } from "../src/document.ts";

const HOSTS = "127.0.0.1 localhost shop.test\n10.0.0.1 api.test\n::1 api.test\n# 10.0.0.2 old.test\n";

const ask = (words: string[], current = "", content = HOSTS) =>
  complete(words, current, {
    commands: { list: ["json"], add: ["file", "expect"], set: [], remove: ["all"], disable: [], enable: [], note: [], alias: [], use: [], profile: [], unapply: [], export: [], apply: ["yes", "result"], doctor: [], restore: [], completion: [] },
    aliases: { rm: "remove" },
    valued: { "-f": "file", "--file": "file", "--ip": "ip", "-c": "comment", "-p": "profile", "--alias": "alias" },
    read: (file) => parse(Buffer.from(file ? `1.1.1.1 from-${file}.test\n` : content)),
    backups: () => ["b2.bak", "b1.bak"],
  });

test("commands, then what each one takes", () => {
  assert.deepEqual(ask([], "re"), ["remove", "restore"]);
  assert.deepEqual(ask(["remove"]), ["localhost", "shop.test", "api.test"]);
  assert.deepEqual(ask(["rm", "--all"], "O"), ["old.test"]);
  assert.deepEqual(ask(["remove", "shop.test"]), ["localhost", "api.test"]);
  assert.deepEqual(ask(["enable"]), ["old.test"]);
  assert.deepEqual(ask(["note"]), ["localhost", "shop.test", "api.test", "old.test"]);
  assert.deepEqual(ask(["note", "api.test"]), []);
  const grouped = "# hostedit:profile one\n1.1.1.1 a\n# hostedit:end\n# hostedit:profile two\n# hostedit:end\n";
  assert.deepEqual(ask(["use"], "", grouped), ["one", "two"]);
  assert.deepEqual(ask(["profile"]), ["list", "show", "move", "delete"]);
  assert.deepEqual(ask(["profile", "delete"], "t", grouped), ["two"]);
  assert.deepEqual(ask(["export"], "", grouped), ["one", "two"]);
  assert.deepEqual(ask(["unapply"], "", "# hostedit:project shop\n1.1.1.1 a\n# hostedit:project-end\n"), ["shop"]);
  assert.deepEqual(ask(["apply"], "--"), ["--yes", "--help"]);
  // One in a profile that's off can't be enabled by itself.
  assert.deepEqual(ask(["enable"], "", "# 1.1.1.1 a\n# hostedit:profile off\n# 2.2.2.2 b\n# hostedit:end\n# hostedit:profile on\n# 3.3.3.3 c\n4.4.4.4 d\n# hostedit:end\n"), ["a", "c"]);
  assert.deepEqual(ask(["profile", "move", "one"], "", grouped), ["a"]);
  assert.deepEqual(ask(["remove", "-p"], "", grouped), ["one", "two", "none"]);
  const aliased = "1.1.1.1 a.test # @one note\n# 2.2.2.2 b.test # @two\n3.3.3.3 c.test # @$(id)\n";
  assert.deepEqual(ask(["disable"], "", aliased), ["one", "a.test", "c.test"]);
  assert.deepEqual(ask(["enable"], "", aliased), ["two", "b.test"]);
  assert.deepEqual(ask(["alias"], "", aliased), ["one", "two", "a.test", "b.test", "c.test"]);
  assert.deepEqual(ask(["alias", "one"], "", aliased), []);
  assert.deepEqual(ask(["remove", "one", "--ip"], "", aliased), ["1.1.1.1"]);
  assert.deepEqual(ask(["add", "1.1.1.1", "x.test", "--alias"], "", aliased), []);
  assert.deepEqual(ask(["add"]), ["127.0.0.1", "10.0.0.1", "::1"]);
  assert.deepEqual(ask(["add", "1.1.1.1"]), []);
  assert.deepEqual(ask(["set", "1.1.1.1"], "a"), ["api.test"]);
  assert.deepEqual(ask(["restore"]), ["b2.bak", "b1.bak"]);
  assert.deepEqual(ask(["completion"], "p"), ["powershell"]);
  assert.deepEqual(ask(["nonsense"]), []);
  assert.deepEqual(ask(["constructor"]), []);
});

test("options and their values", () => {
  assert.deepEqual(ask(["add"], "--"), ["--file", "--help"]);
  assert.deepEqual(ask(["disable", "api.test", "--ip"]), ["10.0.0.1", "::1"]);
  assert.deepEqual(ask(["remove", "-f"]), []);
  assert.deepEqual(ask(["remove", "-f", "x"]), ["from-x.test"]);
  assert.deepEqual(ask(["remove", "--file=y"]), ["from-y.test"]);
  assert.deepEqual(ask(["-c", "a note", "remove"], "s"), ["shop.test"]);
});

test("a name that could be code to a shell is never offered", () => {
  assert.deepEqual(ask(["remove"], "", "1.1.1.1 $(id) `id` a;b ok.test 'x &y\n"), ["ok.test"]);
});

test("every name in package.json gets completion", () => {
  const { bin } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(bin), NAMES);
  assert.equal(new Set(Object.values(bin)).size, 1);
});

test("a block list doesn't flood the terminal", () => {
  assert.equal(ask(["remove"], "", Array.from({ length: 2000 }, (_, i) => `0.0.0.0 h${i}.test\n`).join("")).length, 500);
});

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url)).replaceAll("\\", "/");
const NODE = process.execPath.replaceAll("\\", "/");

/** Runs code in a shell where `hostedit` is this copy and completion is set up. */
function shell(t: TestContext, name: string, command: string, args: string[], code: (file: string) => string): string[] | null {
  const dir = fs.mkdtempSync(join(tmpdir(), "hostedit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hosts = join(dir, "hosts").replaceAll("\\", "/");
  fs.writeFileSync(hosts, HOSTS);
  const setup = join(dir, `setup.${name === "powershell" ? "ps1" : name}`).replaceAll("\\", "/");
  fs.writeFileSync(setup, script(name)!);
  const file = join(dir, name === "powershell" ? "run.ps1" : "run").replaceAll("\\", "/");
  fs.writeFileSync(file, code(setup).replaceAll("HOSTS", hosts));
  const r = spawnSync(command, [...args, file], { encoding: "utf8" });
  if (r.error) {
    // CI sets this where all of them are installed, so that none is skipped by accident.
    assert.ok(!process.env["HOSTEDIT_SHELLS"]?.split(" ").includes(name), `${name} should be here`);
    t.skip(`no ${command} here`);
    return null;
  }
  assert.equal(r.stderr, "");
  return r.stdout.trim().split(/\r?\n/);
}

const EXPECTED = ["remove restore", "api.test", "localhost shop.test api.test", "powershell"];
/** What each shell gives for "hed re" and "hst re". */
const SHORT = ["remove restore", "remove restore"];

// Windows has a "bash" that starts WSL, which can't see this copy.
test("bash", { skip: process.platform === "win32" }, (t) => {
  const seen = shell(t, "bash", "bash", ["--norc"], (setup) => `
hostedit() { "${NODE}" "${CLI}" "$@"; }
. "${setup}"
try() { COMP_LINE="$1"; COMP_POINT=\${#1}; COMPREPLY=(); _hostedit hostedit; echo "\${COMPREPLY[*]}"; }
try "hostedit re"
try "hostedit remove -f HOSTS a"
try "hostedit remove -f HOSTS "
try "hostedit completion p"
try "hostedit add -f HOSTS ::"
hed() { hostedit "$@"; }
hst() { hostedit "$@"; }
for name in hed hst; do
  COMP_LINE="$name re"; COMP_POINT=\${#COMP_LINE}; COMPREPLY=()
  $(complete -p $name | sed -E 's/.*-F ([^ ]+).*/\\1/') $name; echo "\${COMPREPLY[*]}"
done
`);
  // bash already has the "::", so it's given only what follows.
  if (seen) assert.deepEqual(seen, [...EXPECTED, "1", ...SHORT]);
});

test("zsh", (t) => {
  const seen = shell(t, "zsh", "zsh", ["-f"], (setup) => `
hostedit() { "${NODE}" "${CLI}" "$@" }
compdef() { shift; registered=($@) }
compadd() { shift; echo "$*" }
_files() { echo files }
. "${setup}"
try() { words=("$@"); CURRENT=$#; _hostedit }
try hostedit re
try hostedit remove -f HOSTS a
try hostedit remove -f HOSTS ""
try hostedit completion p
try hostedit remove -f ""
hed() { hostedit "$@" }
hst() { hostedit "$@" }
for name in \${registered[2,-1]}; do try $name re; done
`);
  if (seen) assert.deepEqual(seen, [...EXPECTED, "files", ...SHORT]);
});

test("fish", (t) => {
  const seen = shell(t, "fish", "fish", ["--no-config"], (setup) => `
function hostedit; "${NODE}" "${CLI}" $argv; end
function hed; hostedit $argv; end
function hst; hostedit $argv; end
source "${setup}"
for line in "hostedit re" "hostedit remove -f HOSTS a" "hostedit remove -f HOSTS " "hostedit completion p" "hed re" "hst re"
  echo (complete -C $line | sort)
end
`);
  if (seen) assert.deepEqual(seen, [...EXPECTED, ...SHORT].map((l) => l.split(" ").sort().join(" ")));
});

for (const command of ["pwsh", "powershell"]) {
  test(command, (t) => {
    const seen = shell(t, "powershell", command, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"], (setup) => `
function hostedit { & "${NODE}" "${CLI}" @args }
Get-Content -Raw "${setup}" | Invoke-Expression
function hed { hostedit @args }
function hst { hostedit @args }
foreach ($line in "hostedit re", "hostedit remove -f HOSTS a", "hostedit remove -f HOSTS ", "hostedit completion p", "hed re", "hst re") {
  "$([System.Management.Automation.CommandCompletion]::CompleteInput($line, $line.Length, $null).CompletionMatches.CompletionText)"
}
`);
    if (seen) assert.deepEqual(seen, [...EXPECTED, ...SHORT]);
  });
}
