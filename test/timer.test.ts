/** The scripts that the system timer runs, on throwaway files and without administrator rights. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import * as d from "../src/document.ts";
import * as timer from "../src/timer.ts";

const windows = process.platform === "win32";
const PAST = "2020-01-01 00:00Z";
const LATER = "2090-01-01 00:00Z";

/** The script itself, with only the places it works on changed. It finds nothing left to remove but its own folder. */
function runner(t: TestContext) {
  const dir = fs.mkdtempSync(join(tmpdir(), "hostedit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hosts = join(dir, "hosts");
  const folder = join(dir, "timer");
  const script = join(dir, windows ? "expire.ps1" : "expire.sh");
  const swap = (text: string, pairs: [string | RegExp, string][]) =>
    pairs.reduce((s, [from, to]) => {
      assert.ok(typeof from === "string" ? s.includes(from) : from.test(s), String(from));
      return s.replace(from, () => to);
    }, text);
  const text = windows
    ? swap(timer.windowsScript, [[/^\$folder = .*$/m, `$folder = '${folder}'`], [/^\$hosts = .*$/m, `$hosts = '${hosts}'`], [/^ +& \(.*schtasks.*$/m, ""]])
    : swap(process.platform === "darwin" ? timer.macScript : timer.linuxScript, [["hosts=/etc/hosts", `hosts='${hosts}'`], [/^folder=.*$/m, `folder='${folder}'`], [/^ +# No end time is left[^]*?^}/m, `  rm -rf '${folder}'\n}`]]);
  fs.writeFileSync(script, text);
  return {
    dir,
    hosts,
    run(content: Buffer | string) {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(hosts, content);
      const r = windows
        ? spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], { encoding: "utf8" })
        : spawnSync("/bin/sh", [script], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!fs.existsSync(`${hosts}.hostedit.lock`));
      return { bytes: fs.readFileSync(hosts), stays: fs.existsSync(folder), backups: fs.readdirSync(dir).filter((n) => /^hosts\.hostedit-\d{8}T\d{9}Z\.bak$/.test(n)) };
    },
  };
}

test("the timer's script turns off what is over and changes no other byte", (t) => {
  const r = runner(t);
  const lines = [
    "\xef\xbb\xbf# hosts",
    "127.0.0.1 localhost",
    `10.0.0.1 over.test # (until ${PAST})`,
    `\t10.0.0.2\tover-too.test b.test  #@x (since ${PAST}, until ${PAST})  caf\xe9 \xff $(id) \`id\` %s \\n '"`,
    `10.0.0.3 later.test # @y (since ${PAST}, until ${LATER}) (until ${PAST})`,
    `10.0.0.4 note.test # my note (until ${PAST})`,
    `10.0.0.5 near.test # (until ${PAST})x`,
    `10.0.0.6 bad.test # (until 2020-1-1 00:00Z)`,
    `10.0.0.7 since.test # (since ${PAST})`,
    `# 10.0.0.8 off.test # (until ${PAST})`,
    `# just words (until ${PAST})`,
    "",
  ];
  for (const [eol, last] of [["\n", "\n"], ["\r\n", "\r\n"], ["\n", ""]] as const) {
    const before = Buffer.from(lines.join(eol) + `::1 end.test # (until ${PAST})${last}`, "latin1");
    const { bytes, stays, backups } = r.run(before);
    const wanted = Buffer.from(lines.map((l) => (/^\s*10\.0\.0\.[12]\s/.test(l) ? `# ${l}` : l)).join(eol) + `# ::1 end.test # (until ${PAST})${last}`, "latin1");
    assert.equal(bytes.toString("latin1"), wanted.toString("latin1"));
    assert.ok(stays, "one end time is still to come");
    // It has to agree with what hostedit itself makes of the file.
    const now = new Date();
    const own = d.parse(before).lines.map((l) => (l.kind === "entry" && d.timesOf(l).until && d.timesOf(l).until! <= now ? `# ${l.text}` : l.text));
    assert.deepEqual(d.parse(bytes).lines.map((l) => l.text), own);
    assert.ok(fs.readFileSync(join(r.dir, backups.at(-1)!)).equals(before));
  }
});

test("the timer's script leaves the file alone when nothing is over, and goes away when nothing is to come", (t) => {
  const r = runner(t);
  const waiting = `1.1.1.1 a # (until ${LATER})\n`;
  assert.deepEqual(r.run(waiting), { bytes: Buffer.from(waiting), stays: true, backups: [] });
  assert.deepEqual(r.run("1.1.1.1 a\n"), { bytes: Buffer.from("1.1.1.1 a\n"), stays: false, backups: [] });
  assert.equal(r.run("").bytes.length, 0);
  // A lock from a program that is gone doesn't stop it.
  fs.writeFileSync(`${r.hosts}.hostedit.lock`, "99999999");
  assert.equal(r.run(`1.1.1.1 a # (until ${PAST})\n`).bytes.toString(), `# 1.1.1.1 a # (until ${PAST})\n`);
});

test("nothing that a user can change gets into what the timer runs", () => {
  for (const s of [timer.linuxScript, timer.macScript]) {
    assert.doesNotMatch(s, /node|npm|\$HOME|\$1|\$@|\beval\b|\/tmp|\/usr\/local/);
    assert.match(s, /^PATH=\/usr\/bin:\/bin:\/usr\/sbin:\/sbin$/m);
  }
  assert.doesNotMatch(timer.windowsScript, /node|npm|\$env:|\$args|Invoke-Expression|\biex\b|TEMP/i);
  assert.doesNotMatch(timer.WINDOWS_INSTALL, /\$env:|%\w+%/i);
  assert.match(timer.windowsScript, /^[\x00-\x7f]*$/);
});

test("the script's folder has to belong to root, and so does everything above it", () => {
  const stat = (odd: string, change: object) => (path: string) => ({ uid: 0, mode: 0o755, isSymbolicLink: () => false, ...(path === odd ? change : {}) });
  timer.assertRootOnly("/var/lib/hostedit", stat("", {}));
  for (const odd of ["/var/lib/hostedit", "/var/lib", "/"]) {
    assert.throws(() => timer.assertRootOnly("/var/lib/hostedit", stat(odd, { uid: 1000 })), /doesn't belong to root/);
    assert.throws(() => timer.assertRootOnly("/var/lib/hostedit", stat(odd, { mode: 0o775 })), /can be changed by others/);
    assert.throws(() => timer.assertRootOnly("/var/lib/hostedit", stat(odd, { isSymbolicLink: () => true })), /is a link/);
  }
});

test("each system is told the right times", () => {
  const at = [new Date("2027-01-15T10:30Z"), new Date("2027-02-01T00:00Z")];
  assert.match(timer.linuxTimer(at), /OnCalendar=2027-01-15 10:30:00 UTC\nOnCalendar=2027-02-01 00:00:00 UTC\n/);
  assert.match(timer.windowsTask(at, at[0]!), /<StartBoundary>2027-01-15T10:30:01Z<\/StartBoundary>/);
  const local = at[0]!;
  assert.match(timer.macPlist(at), new RegExp(`<key>Day</key><integer>${local.getDate()}</integer><key>Hour</key><integer>${local.getHours()}</integer>`));
  const doc = d.parse(Buffer.from(`1.1.1.1 a # (until ${LATER})\n1.1.1.1 b # (until ${PAST})\n1.1.1.1 c # (until ${LATER})\n# 1.1.1.1 d # (until 2050-01-01 00:00Z)\n`));
  assert.deepEqual(timer.deadlines(doc).map((x) => x.getUTCFullYear()), [2020, 2090]);
});
