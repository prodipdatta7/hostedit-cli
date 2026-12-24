import assert from "node:assert/strict";
import { test } from "node:test";
import * as d from "../src/document.ts";
import { says } from "./says.ts";

const parse = (s: string | Buffer) => d.parse(Buffer.from(s as string));
const text = (doc: d.Doc) => d.serialize(doc).toString("utf8");

// The opening of the file Windows ships, with its commented examples.
const WINDOWS = [
  "# Copyright (c) 1993-2009 Microsoft Corp.",
  "#",
  "# For example:",
  "#",
  "#      102.54.94.97     rhino.acme.com          # source server",
  "",
  "# localhost name resolution is handled within DNS itself.",
  "#\t127.0.0.1       localhost",
  "#\t::1             localhost",
  "",
].join("\r\n");

test("a read and a write give back the same bytes", () => {
  const samples: (string | Buffer)[] = [
    "",
    "\n",
    WINDOWS,
    "\ufeff127.0.0.1 a\r\n",
    "127.0.0.1\ta  b\t# x\n\n\n  ::1 c",
    "garbage here\r\n1.2.3.4 a\nmixed\r\n",
    Buffer.from([0x23, 0x20, 0xe9, 0x80, 0xff, 0x0d, 0x0a]), // not valid UTF-8
  ];
  for (const s of samples) assert.deepEqual(d.serialize(parse(s)), Buffer.from(s as string));
});

test("tells entries, disabled entries, comments and broken lines apart", () => {
  const kinds = parse("127.0.0.1 a\n# 127.0.0.1 a\n#10.0.0.1 b # n\n# plain words\n\nnot-an-ip a\n127.0.0.1\n# 1.2.3.4\n").lines.map((l) => l.kind);
  assert.deepEqual(kinds, ["entry", "disabled", "disabled", "other", "other", "invalid", "invalid", "other"]);
});

test("refuses a UTF-16 file", () => {
  assert.throws(() => d.parse(Buffer.from("127.0.0.1 a\r\n", "utf16le")), /won't touch/);
});

test("add appends and leaves everything before it alone", () => {
  assert.equal(text(d.add(parse(WINDOWS), "127.0.0.1", "api.test")), `${WINDOWS}127.0.0.1 api.test\r\n`);
});

test("add ends an unterminated last line first", () => {
  assert.equal(text(d.add(parse("1.1.1.1 a\n2.2.2.2 b"), "3.3.3.3", "c")), "1.1.1.1 a\n2.2.2.2 b\n3.3.3.3 c\n");
});

test("add changes nothing when the entry is there, whatever its case or spelling", () => {
  for (const s of ["127.0.0.1  x  API.test\n"]) assert.equal(text(d.add(parse(s), "127.0.0.1", "api.test")), s);
  assert.equal(text(d.add(parse("0:0:0:0:0:0:0:1 a\n"), "::1", "a")), "0:0:0:0:0:0:0:1 a\n");
});

test("add refuses a second address, but IPv4 and IPv6 can live together", () => {
  assert.throws(() => d.add(parse("1.1.1.1 a\n"), "2.2.2.2", "a"), says(/already points to 1\.1\.1\.1.*\| set 2\.2\.2\.2 a/));
  assert.equal(text(d.add(parse("127.0.0.1 a\n"), "::1", "a")), "127.0.0.1 a\n::1 a\n");
});

test("set replaces the address in place and keeps spacing and comment", () => {
  assert.equal(text(d.set(parse("1.1.1.1\t a   # why\n5.5.5.5 z\n"), "2.2.2.2", "a")), "2.2.2.2\t a   # why\n5.5.5.5 z\n");
});

test("set takes one name off a shared line", () => {
  assert.equal(text(d.set(parse("1.1.1.1 a  b\tc # n\n5.5.5.5 z\n"), "2.2.2.2", "b")), "1.1.1.1 a\tc # n\n2.2.2.2 b\n5.5.5.5 z\n");
});

test("set clears repeats, prefers the right line, and adds what's missing", () => {
  assert.equal(text(d.set(parse("1.1.1.1 a\n2.2.2.2 a b\n3.3.3.3 a\n"), "2.2.2.2", "a")), "2.2.2.2 a b\n");
  assert.equal(text(d.set(parse(""), "2.2.2.2", "a")).trim(), "2.2.2.2 a");
  assert.equal(text(d.set(parse("::1 a\n"), "2.2.2.2", "a")), "::1 a\n2.2.2.2 a\n");
});

test("set keeps an unterminated shared last line apart from the new one", () => {
  assert.equal(text(d.set(parse("9.9.9.9 q\n1.1.1.1 a b"), "2.2.2.2", "a")), "9.9.9.9 q\n1.1.1.1 b\n2.2.2.2 a");
});

test("comments are stored as UTF-8 and replaced on set", () => {
  const doc = d.set(parse("1.1.1.1 a # old\n"), "1.1.1.1", "a", "Größe বাংলা");
  assert.equal(text(doc), "1.1.1.1 a # Größe বাংলা\n");
  assert.equal(d.noteOf(doc.lines[0]!), "Größe বাংলা");
});

test("add puts a note on an entry that's already there", () => {
  assert.equal(text(d.add(parse("1.1.1.1\ta\n2.2.2.2 b # b\n"), "1.1.1.1", "a", "why")), "1.1.1.1\ta # why\n2.2.2.2 b # b\n");
  assert.equal(text(d.add(parse("1.1.1.1 a # old\n"), "1.1.1.1", "a", "")), "1.1.1.1 a # old\n");
});

test("note changes the note and nothing else", () => {
  const s = "1.1.1.1\t a   # old\r\n# 2.2.2.2 b\r\n3.3.3.3 c d";
  const change = (host: string, note: string) => text(d.note(parse(s), { host }, note));
  assert.equal(change("A", "Größe # 2"), s.replace("   # old", " # Größe # 2"));
  assert.equal(change("a", ""), s.replace("   # old", ""));
  assert.equal(change("a", "old"), s);
  assert.equal(change("b", "off"), s.replace("b\r", "b # off\r"));
  assert.equal(change("c", "both"), `${s} # both`);
  // What was written reads back, and clearing it restores the line.
  const off = d.note(parse("# 2.2.2.2 b\n"), { host: "b" }, "off");
  assert.deepEqual([off.lines[0]!.kind, d.noteOf(off.lines[0]!)], ["disabled", "off"]);
  assert.equal(text(d.note(off, { host: "b" }, "")), "# 2.2.2.2 b\n");
});

test("note asks which one when a name has several addresses", () => {
  const s = "1.1.1.1 a\n# 2.2.2.2 a\n1.1.1.1 a\n";
  assert.throws(() => d.note(parse(s), { host: "a" }, "n"), /1\.1\.1\.1 and 2\.2\.2\.2\. Pick one with --ip/);
  assert.equal(text(d.note(parse(s), { host: "a", ip: "2.2.2.2" }, "n")), "1.1.1.1 a\n# 2.2.2.2 a # n\n1.1.1.1 a\n");
  assert.throws(() => d.note(parse(s), { host: "zz" }, "n"), /isn't in the hosts file/);
});

test("remove takes the name and only the name", () => {
  const s = "1.1.1.1 a aa a.b # a\n# a stays here\n2.2.2.2 a\n";
  assert.equal(text(d.remove(parse(s), { host: "A" })), "1.1.1.1 aa a.b # a\n# a stays here\n");
  assert.equal(text(d.remove(parse(s), { host: "a", ip: "2.2.2.2" })), "1.1.1.1 a aa a.b # a\n# a stays here\n");
  assert.throws(() => d.remove(parse(s), { host: "nope" }), /isn't in the hosts file/);
});

test("remove leaves disabled entries unless told otherwise", () => {
  assert.throws(() => d.remove(parse(WINDOWS), { host: "rhino.acme.com" }), says(/\| --all/));
  assert.doesNotMatch(text(d.remove(parse(WINDOWS), { host: "rhino.acme.com" }, true)), /rhino/);
});

test("disable then enable gives back the same bytes", () => {
  for (const s of ["1.1.1.1\ta  # n\r\n2.2.2.2 b", "  1.1.1.1 a\n"]) {
    const off = d.disable(parse(s), { host: "a" });
    assert.equal(off.lines[0]!.kind, "disabled");
    assert.equal(text(d.enable(d.parse(d.serialize(off)), { host: "a" })), s);
  }
});

test("disable and enable split a shared line", () => {
  const off = d.disable(parse("1.1.1.1 a b # n\n"), { host: "a" });
  assert.equal(text(off), "1.1.1.1 b # n\n# 1.1.1.1 a # n\n");
  assert.equal(text(d.enable(parse("# 1.1.1.1 a b\n"), { host: "b" })), "# 1.1.1.1 a\n1.1.1.1 b\n");
});

test("enable asks which one when addresses differ, and won't create a clash", () => {
  const s = "# 1.1.1.1 a\n# 2.2.2.2 a\n";
  assert.throws(() => d.enable(parse(s), { host: "a" }), /Pick one with --ip/);
  assert.equal(text(d.enable(parse(s), { host: "a", ip: "2.2.2.2" })), "# 1.1.1.1 a\n2.2.2.2 a\n");
  assert.throws(() => d.enable(parse("1.1.1.1 a\n# 2.2.2.2 a\n"), { host: "a" }), /Disable that first/);
});

test("check reports broken, repeated and clashing lines", () => {
  const found = d.check(parse("127.0.0.1 a\n300.1.1.1 b\n127.0.0.1 A\n10.0.0.1 a\n::1 a\n1.1.1.1 bad/name\n"));
  assert.deepEqual(found.map((i) => i.line), [2, 3, 4, 6]);
  assert.deepEqual(d.check(parse(WINDOWS)), []);
});

test("diff lists exactly the lines that changed", () => {
  const show = (a: string, b: string) => d.diff(parse(a), parse(b)).map((r) => `${r.sign}${r.line}${r.text}`);
  assert.deepEqual(show("a\nb\nc\n", "a\nc\nd\n"), ["-2b", "+3d"]);
  assert.deepEqual(show("a\n", "a\r\n"), []);
  assert.deepEqual(show("x\ny\nx\n", "y\nx\n"), ["-1x"]);
});

test("diff stays quick on two large, different files", () => {
  const list = (tag: string) => parse(Buffer.from(Array.from({ length: 150_000 }, (_, i) => `0.0.0.0 ${i % 2 ? "same" : tag}${i}.test\n`).join("")));
  const started = performance.now();
  assert.equal(d.diff(list("old"), list("new")).length, 150_000);
  // Searching the whole file for every line took over a minute here.
  assert.ok(performance.now() - started < 20_000);
});

test("printing can't send control codes to the terminal", () => {
  assert.doesNotMatch(d.printable("\x1b[31mred\x07"), /[\x00-\x1f]/);
});
