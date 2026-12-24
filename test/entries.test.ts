import assert from "node:assert/strict";
import { test } from "node:test";
import * as d from "../src/document.ts";
import * as e from "../src/entries.ts";
import * as p from "../src/profiles.ts";
import { says } from "./says.ts";

const parse = (s: string) => d.parse(Buffer.from(s));
const text = (doc: d.Doc) => d.serialize(doc).toString("utf8");

test("a comment is read as an alias and a note", () => {
  const read = (comment: string) => {
    const l = parse(`1.1.1.1 a ${comment}`).lines[0]!;
    return [d.aliasOf(l), d.noteOf(l)];
  };
  assert.deepEqual(read("# @riqs RIQS project"), ["riqs", "RIQS project"]);
  assert.deepEqual(read("#@Riqs"), ["riqs", ""]);
  assert.deepEqual(read("# @x\tGröße @y # z"), ["x", "Größe @y # z"]);
  for (const s of ["# plain", "# mail me@x.test", "# @", "# @a.b c", "# @-a", "# @ a", ""]) assert.deepEqual(read(s), [null, s.slice(2)], s);
  const off = parse("# 1.1.1.1 a # @x n").lines[0]!;
  assert.deepEqual([off.kind, d.aliasOf(off), d.noteOf(off)], ["disabled", "x", "n"]);
  // Prose isn't an entry, so it can't have an alias that a command would find.
  assert.equal(e.search(parse("# @x words\n"), "x"), null);
});

test("a host wins over an alias, and an alias over a note", () => {
  const by = (s: string, word: string) => e.search(parse(s), word)?.by;
  assert.equal(by("1.1.1.1 x\n2.2.2.2 b # @x\n3.3.3.3 c # x\n", "X"), "host");
  assert.equal(by("2.2.2.2 b # @x\n3.3.3.3 c # x\n", "x"), "alias");
  assert.equal(by("2.2.2.2 b # @x\n", "@X"), "alias");
  assert.equal(by("3.3.3.3 c # X\n", "x"), "note");
  assert.equal(by("3.3.3.3 c # x y\n", "x"), undefined);
  // An entry without a note isn't what an empty word means.
  assert.equal(by("3.3.3.3 c\n", " "), undefined);
});

test("splitting a line never leaves two entries with one alias", () => {
  const s = "1.1.1.1 a b # @x n\n";
  assert.equal(text(d.disable(parse(s), { host: "a" })), "1.1.1.1 b # @x n\n# 1.1.1.1 a # n\n");
  assert.equal(text(p.move(parse(s), "new", { host: "a" })).replaceAll("\r", ""), "1.1.1.1 b # @x n\n# hostedit:profile new\n1.1.1.1 a # n\n# hostedit:end\n");
  assert.equal(text(d.set(parse(s), "2.2.2.2", "a", "m")), "1.1.1.1 b # @x n\n2.2.2.2 a # m\n");
  assert.equal(text(d.disable(parse("1.1.1.1 a # @x n\n"), { host: "a" })), "# 1.1.1.1 a # @x n\n");
  assert.equal(text(d.set(parse("1.1.1.1 a # @x n\n"), "2.2.2.2", "a", "m")), "2.2.2.2 a # @x m\n");
  assert.equal(text(d.note(parse(s), { host: "a" }, "")), "1.1.1.1 a b # @x\n");
});

test("an alias means its whole line, and only that", () => {
  const s = "9.9.9.9\tz  #  keep\r\n1.1.1.1  a b # @x n\r\n1.1.1.1 a\r\n";
  const off = e.disable(parse(s), 1);
  assert.equal(text(off), s.replace("1.1.1.1  a", "# 1.1.1.1  a"));
  assert.equal(text(e.disable(off, 1)), text(off));
  assert.equal(text(e.enable(off, 1)), s);
  assert.equal(text(e.set(parse("1.1.1.1 a b # @x n\n"), 0, "2.2.2.2", "")), "2.2.2.2 a b # @x n\n");
  assert.throws(() => e.set(parse(s), 1, "2.2.2.2", ""), /a already points to 1\.1\.1\.1/);
  assert.throws(() => e.enable(parse("# 1.1.1.1 a b # @x\n2.2.2.2 b\n"), 0), /b already points to 2\.2\.2\.2/);
  assert.equal(text(e.enable(parse("# 1.1.1.1 a # @x\n::1 a\n"), 0)), "1.1.1.1 a # @x\n::1 a\n");
  assert.equal(text(e.remove(parse(s), 1, "x")), "9.9.9.9\tz  #  keep\r\n1.1.1.1 a\r\n");
  assert.throws(() => e.remove(off, 1, "x"), /--all/);
  assert.equal(e.remove(off, 1, "x", true).lines.length, 2);
  const grouped = parse("# hostedit:profile s\n# 1.1.1.1 a # @x\n# hostedit:end\n");
  assert.equal(e.remove(grouped, 1, "x").lines.length, 2);
  assert.throws(() => e.enable(grouped, 1), says(/\| use s/));
  assert.equal(text(p.move(parse("1.1.1.1 a b # @x n\n2.2.2.2 c\n"), "new", 0)), "2.2.2.2 c\n# hostedit:profile new\n1.1.1.1 a b # @x n\n# hostedit:end\n");
});

test("an alias is refused when it's taken, a host or not a valid one", () => {
  const doc = parse("1.1.1.1 a # @x\n2.2.2.2 b\n# 3.3.3.3 c\n");
  assert.throws(() => e.setAlias(doc, 1, "x"), /taken:\n {2}line 1: 1\.1\.1\.1 a \(alias x\)/);
  assert.throws(() => e.setAlias(doc, 1, "c"), /a host in the file already \(line 3\)/);
  assert.equal(e.setAlias(doc, 0, "x"), doc);
  assert.equal(text(e.setAlias(doc, 0, "y")), "1.1.1.1 a # @y\n2.2.2.2 b\n# 3.3.3.3 c\n");
  assert.throws(() => e.refuseAlias(doc, "9.9.9.9", "x"), says(/\| set 9\.9\.9\.9 x/));
  for (const bad of ["", "a.b", "a b", "-a", "é", "a".repeat(41)]) assert.throws(() => e.requireAlias(bad), /can't be an alias/);
  assert.equal(e.requireAlias("@Riqs"), "riqs");
});

test("giving an alias asks which entry when a host has several", () => {
  const doc = parse("1.1.1.1 a\n::1 a\n# hostedit:profile s\n# 2.2.2.2 a\n# hostedit:end\n");
  assert.throws(() => e.one(doc, "a", {}), says(/\| --profile none \| --profile s/));
  assert.throws(() => e.one(doc, "a", { profile: "none" }), says(/\| --ip 1\.1\.1\.1 \| --ip ::1/));
  assert.equal(e.one(doc, "a", { profile: "none", ip: "::1" }), 1);
  assert.equal(e.one(doc, "a", { profile: "s" }), 3);
  assert.equal(e.one(parse("# 1.1.1.1 a\n1.1.1.1 a\n"), "a", {}), 1);
  assert.throws(() => e.one(doc, "nope", {}), /isn't in the hosts file/);
});

test("--ip and --profile narrow a note down", () => {
  const doc = parse("1.1.1.1 a # n\n# hostedit:profile s\n# 2.2.2.2 b # n\n# hostedit:end\n");
  assert.throws(() => e.pick(doc, "n"), /2 entries have the note.*\n.*line 1.*\n.*line 3: 2\.2\.2\.2 b \(profile s\)/);
  assert.equal(e.pick(doc, "n", { profile: "s" }), 2);
  assert.equal(e.pick(doc, "n", { ip: "1.1.1.1" }), 0);
  assert.throws(() => e.pick(doc, "n", { ip: "3.3.3.3" }), /somewhere else/);
  assert.equal(e.pick(doc, "valid.host"), null);
});

test("check finds aliases that were repeated or shadowed by hand", () => {
  assert.deepEqual(e.check(parse("1.1.1.1 a # @x\n# 2.2.2.2 b # @X\n3.3.3.3 c # @a\n4.4.4.4 d # @ok\n")), [
    { line: 2, message: 'the alias "x" is already on line 1' },
    { line: 3, message: 'the alias "a" is also a host, on line 1' },
  ]);
  assert.throws(() => e.pick(parse("1.1.1.1 a # @x\n2.2.2.2 b # @x\n"), "x"), /has to be unique/);
});

test("whatever is done, no alias is ever repeated and nothing else is touched", () => {
  let seed = 7;
  const pick = <T>(items: readonly T[]): T => items[(seed = (seed * 48271) % 2147483647) % items.length]!;
  const hosts = ["a", "b", "c"] as const;
  const ips = ["1.1.1.1", "2.2.2.2", "::1"] as const;
  let done = 0;
  for (let round = 0; round < 3000; round++) {
    const line = (n: number) => `${pick(["", "# "])}${pick(ips)} ${pick(hosts)}${pick(["", ` ${pick(hosts)}`])}${pick(["", ` # @l${n}`, ` # @l${n} note`, " # note"])}`;
    let doc = parse(["9.9.9.9\tz  #  @keep  this ", line(1), line(2), "# hostedit:profile p", line(3), line(4), "# hostedit:end", ""].join(pick(["\n", "\r\n"])));
    const kept = doc.lines[0]!;
    for (let step = 0; step < 5; step++) {
      const [host, ip, word] = [pick(hosts), pick(ips), pick(["l1", "l2", "l3", "l4", "n1", "note"])];
      try {
        const at = e.pick(doc, word);
        doc = pick([
          () => e.setAlias(doc, e.one(doc, host, {}), pick(["n1", "l1", "l3"])),
          () => (at === null ? doc : e.disable(doc, at)),
          () => (at === null ? doc : e.enable(doc, at)),
          () => (at === null ? doc : e.set(doc, at, ip, pick(["", "m"]))),
          () => (at === null ? doc : e.note(doc, at, "m")),
          () => (at === null ? doc : p.move(doc, "p", at)),
          () => p.move(doc, "p", { host }),
          () => p.edit(doc, { host }, { profile: undefined }, (part) => d.disable(part, { host })),
          () => p.edit(doc, { host }, { profile: undefined, adds: true }, (part) => d.set(part, ip, host, "m")),
          () => p.use(doc, pick(["p", null])),
        ])();
        done++;
      } catch (error) {
        if ((error as Error).name === "TypeError") throw error;
      }
      assert.equal(doc.lines[0], kept);
      assert.deepEqual(e.check(doc), []);
      assert.deepEqual(p.scan(doc).issues, []);
      assert.deepEqual(d.parse(d.serialize(doc)), doc);
    }
  }
  assert.ok(done > 5000, `${done} changes`);
});

test("a large block list stays quick", () => {
  const doc = parse(Array.from({ length: 150_000 }, (_, i) => `0.0.0.0 h${i}.test # n${i}\n`).join("") + "1.1.1.1 a # @x\n");
  const started = performance.now();
  assert.equal(e.pick(doc, "x"), 150_000);
  assert.equal(e.pick(doc, "n77"), 77);
  e.set(doc, 150_000, "2.2.2.2", "m");
  assert.deepEqual(e.check(doc), []);
  assert.ok(performance.now() - started < 10_000);
});
