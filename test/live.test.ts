import assert from "node:assert/strict";
import { test } from "node:test";
import * as d from "../src/document.ts";
import * as live from "../src/live.ts";
import { displayWidth } from "../src/table.ts";
import { destination } from "../src/validate.ts";

const plain = (_: string, text: string): string => text;
const now = new Date(2026, 11, 25);
const FILE = "127.0.0.1 localhost\n# a comment\n# 1.1.1.1 off.test # @off old one\n2.2.2.2 on.test\n3.3.3.3 off.test\n";
const isProtected = (h: string) => h === "localhost";

function open(text = FILE): live.State {
  const doc = d.parse(Buffer.from(text));
  const rows = doc.lines.flatMap((l, i) =>
    l.kind === "entry" || l.kind === "disabled"
      ? [{ line: i + 1, status: l.kind === "entry" ? ("active" as const) : ("disabled" as const), hosts: l.hosts, alias: d.aliasOf(l), ip: l.ip, pointsTo: destination(l.ip), since: null, until: null, note: d.noteOf(l), profile: null, project: null }]
      : [],
  );
  return live.start(doc, rows);
}
const keys = (s: live.State, ...names: string[]) => names.reduce((state, name) => live.press(state, name.length === 1 ? { text: name, name } : { name }, 10, isProtected), s);

test("the cursor goes through the entries as they're drawn, and stops at the ends", () => {
  const s = open();
  assert.deepEqual(live.visible(s).map((r) => r.line), [1, 4, 5, 3], "what's off comes last");
  assert.equal(s.at, 1);
  assert.equal(keys(s, "up").at, 1);
  assert.equal(keys(s, "down", "down").at, 5);
  assert.equal(keys(s, "end").at, 3);
  assert.equal(keys(s, "pagedown", "home").at, 1);
});

test("Space switches with the same rules as the commands", () => {
  const off = keys(open(), "down", "space");
  assert.deepEqual(live.switches(off), ["-4"]);
  assert.deepEqual(live.switches(keys(off, "space")), [], "and back");
  assert.match(keys(open(), "space").message, /localhost is a name this computer relies on/);
  // off.test goes to 3.3.3.3 already, until that one is turned off.
  const clash = keys(open(), "end", "space");
  assert.deepEqual(live.switches(clash), []);
  assert.match(clash.message, /off\.test already points to 3\.3\.3\.3/);
  assert.deepEqual(live.switches(keys(open(), "down", "down", "space", "end", "space")), ["+3", "-5"]);
  const profile = keys(open("# hostedit:profile p\n# 1.1.1.1 a.test\n# hostedit:end\n"), "space");
  assert.match(profile.message, /in profile p, which is off/);
});

test("typing filters, Backspace and Esc undo it, and leaving with changes asks", () => {
  const s = keys(open(), "o", "l", "d");
  assert.deepEqual([s.filter, s.at, live.visible(s).length], ["old", 3, 1]);
  assert.equal(keys(s, "backspace").filter, "ol");
  assert.deepEqual([keys(s, "escape").filter, keys(s, "escape").done], ["", null]);
  assert.equal(keys(s, "x").at, null);
  assert.equal(keys(s, "x", "space", "down", "end").at, null, "nothing to be on");
  assert.equal(keys(open(), "escape").done, "quit");
  const changed = keys(open(), "down", "space");
  assert.equal(keys(changed, "escape").done, null);
  assert.equal(keys(changed, "escape", "escape").done, "quit");
  assert.equal(keys(changed, "escape", "up", "escape").done, null);
  assert.equal(keys(changed, "return").done, "save");
  assert.equal(keys(open(), "return").done, null);
  assert.equal(live.press(changed, { name: "c", ctrl: true }, 1, isProtected).done, "quit");
  assert.equal(live.press(open(), { text: "\x1b[31m" }, 1, isProtected).filter, "");
});

test("the screen always fits, and the cursor is always on it", () => {
  const long = Array.from({ length: 60 }, (_, i) => `10.0.0.${i} host-${i}.example.test # note ${i}`).join("\n");
  for (const text of [FILE, `${long}\n# hostedit:profile p\n1.1.1.1 p.test\n# hostedit:end\n`]) {
    for (const [width, height] of [[120, 30], [120, 10], [90, 24], [30, 12], [10, 4], [200, 3]] as const) {
      let s = open(text);
      for (let i = 0; i < 62; i++) {
        const lines = live.screen(s, "/etc/hosts", { width, height }, now, plain);
        assert.ok(lines.length <= height && lines.every((l) => displayWidth(l) <= width), `${width}x${height} at ${i}`);
        const host = d.printable(s.doc.lines[s.at! - 1]!.hosts[0]!);
        assert.ok(lines.some((l) => l.startsWith("►") && (width < 80 || l.includes(host))), `${width}x${height}: ${host}\n${lines.join("\n")}`);
        s = keys(s, "down");
      }
    }
  }
  assert.match(live.screen(keys(open(), "down", "space"), "/etc/hosts", { width: 120, height: 30 }, now, plain).join("\n"), /► │ → off[^\n]*on\.test[^]*Enter save 1 change/);
});
