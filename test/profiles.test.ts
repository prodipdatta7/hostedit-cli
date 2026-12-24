import assert from "node:assert/strict";
import { test } from "node:test";
import * as d from "../src/document.ts";
import * as p from "../src/profiles.ts";
import { says } from "./says.ts";

const parse = (s: string) => d.parse(Buffer.from(s));
const text = (doc: d.Doc) => d.serialize(doc).toString("utf8");
const block = (name: string, ...lines: string[]) => [`# hostedit:profile ${name}`, ...lines, "# hostedit:end", ""].join("\n");
const TWO = `127.0.0.1 localhost\n${block("local", "127.0.0.1\tapi.test  # mine", "  127.0.0.1 web.test")}\n${block("staging", "# 10.0.0.5 api.test", "# a word about it", "# 10.0.0.5 web.test db.test # n")}1.1.1.1 other.test\n`;

test("switching there and back gives the same bytes, with either line ending", () => {
  for (const s of [TWO, TWO.replaceAll("\n", "\r\n"), TWO.slice(0, -1), `\ufeff${TWO}`]) {
    const staging = p.use(parse(s), "staging");
    assert.match(text(staging), /^10\.0\.0\.5 api\.test\r?$/m);
    assert.match(text(staging), /^# 127\.0\.0\.1\tapi\.test {2}# mine\r?$/m);
    assert.match(text(staging), /^# a word about it\r?$/m);
    assert.equal(text(p.use(d.parse(d.serialize(staging)), "local")), s);
    assert.equal(text(p.use(p.use(parse(s), null), "local")), s);
    assert.equal(text(p.use(parse(s), "local")), s);
  }
});

test("use turns on what was disabled by hand, and only in that profile", () => {
  const s = `# 9.9.9.9 z\n${block("a", "1.1.1.1 x", "# 1.1.1.1 y")}`;
  assert.equal(text(p.use(parse(s), "a")), `# 9.9.9.9 z\n${block("a", "1.1.1.1 x", "1.1.1.1 y")}`);
});

test("use refuses a clash, an empty or unknown profile, and an entry it couldn't bring back", () => {
  assert.throws(() => p.use(parse(`3.3.3.3 API.test\n${TWO}`), "staging"), says(/10\.0\.0\.5 in profile staging, but to 3\.3\.3\.3 outside it.*\| disable api\.test --profile none/));
  // The same address twice is untidy, not a clash, and IPv6 is a separate answer.
  assert.ok(p.use(parse(`10.0.0.5 api.test\n::1 web.test\n${TWO}`), "staging"));
  assert.throws(() => p.use(parse(block("a", "# 1.1.1.1 x", "# 2.2.2.2 x")), "a"), /in the same profile/);
  assert.throws(() => p.use(parse(block("a")), "a"), /is empty/);
  assert.throws(() => p.use(parse(TWO), "stagign"), says(/\| stagign staging/));
  assert.throws(() => p.use(parse(TWO), "zzz"), /There is: local, staging/);
  assert.throws(() => p.use(parse(block("a", "1.1.1.1 bad/name") + block("b", "# 1.1.1.1 x")), "b"), /can't be switched off: 1\.1\.1\.1 bad\/name/);
});

test("damaged blocks are reported, and stop changes to profiles", () => {
  const cases: [string, number, RegExp][] = [
    ["# hostedit:profile a\n1.1.1.1 x\n", 1, /has no "# hostedit:end"/],
    [`# hostedit:profile a\n${block("b", "1.1.1.1 x")}`, 1, /before the next one starts/],
    ["1.1.1.1 x\n# hostedit:end\n", 2, /without a profile/],
    [block("a") + block("A"), 3, /already a profile "a"/],
    [block("two words"), 1, /isn't a valid profile name/],
    [block(""), 1, /isn't a valid profile name/],
    [block("none"), 1, /isn't a valid profile name/],
  ];
  for (const [s, line, message] of cases) {
    const { issues } = p.scan(parse(s));
    assert.equal(issues.length, 1, s);
    assert.equal(issues[0]!.line, line, s);
    assert.match(issues[0]!.message, message);
    assert.throws(() => p.use(parse(s), null), /until this is fixed/);
    assert.throws(() => p.add(parse(s), "new", "1.1.1.1", "y", ""), /until this is fixed/);
  }
  assert.deepEqual(p.scan(parse(TWO)).issues, []);
  assert.deepEqual(p.scan(parse("# see hostedit:profile a\n# hostedit:profiles\n")), { profiles: [], issues: [] });
});

test("add makes a profile that's off, and follows one that's on", () => {
  const made = p.add(p.add(parse("1.1.1.1 q\r\n2.2.2.2 r"), "new", "10.0.0.1", "a", "n"), "new", "10.0.0.1", "b", "");
  assert.equal(text(made), "1.1.1.1 q\r\n2.2.2.2 r\r\n# hostedit:profile new\r\n# 10.0.0.1 a # n\r\n# 10.0.0.1 b\r\n# hostedit:end\r\n");
  assert.match(text(p.add(parse(TWO), "local", "127.0.0.1", "new.test", "")), /web\.test\n127\.0\.0\.1 new\.test\n# hostedit:end/);
  assert.throws(() => p.add(parse(TWO), "staging", "10.0.0.6", "api.test", ""), says(/already points to 10\.0\.0\.5.*\| set 10\.0\.0\.6 api\.test --profile staging/));
  assert.equal(text(p.add(parse(TWO), "staging", "10.0.0.5", "api.test", "")), TWO);
  assert.match(text(p.add(parse(TWO), "staging", "10.0.0.5", "api.test", "why")), /^# 10\.0\.0\.5 api\.test # why$/m);
  assert.throws(() => p.add(parse(TWO), "local", "9.9.9.9", "other.test", ""), /1\.1\.1\.1 outside it/);
});

test("move keeps an entry in use when it can", () => {
  const s = "1.1.1.1 a b # n\n# 2.2.2.2 c\n";
  assert.equal(text(p.move(parse(s), "new", { host: "a" })), `1.1.1.1 b # n\n# 2.2.2.2 c\n${block("new", "1.1.1.1 a # n")}`);
  assert.equal(text(p.move(parse("1.1.1.1 a"), "new", { host: "a" })).replaceAll("\r", ""), block("new", "1.1.1.1 a"));
  // Another profile is on, so the new one can't be.
  assert.match(text(p.move(parse(TWO), "new", { host: "other.test" })), /profile new\n# 1\.1\.1\.1 other\.test\n/);
  assert.match(text(p.move(parse(TWO), "local", { host: "other.test" })), /web\.test\n1\.1\.1\.1 other\.test\n# hostedit:end/);
  assert.match(text(p.move(parse(`${TWO}# 5.5.5.5 off.test\n`), "local", { host: "off.test" })), /web\.test\n# 5\.5\.5\.5 off\.test\n/);
  assert.equal(text(p.move(parse(TWO), "local", { host: "api.test" })), TWO);
  assert.throws(() => p.move(parse(TWO), "local", { host: "db.test" }), /in profile staging/);
  assert.throws(() => p.move(parse(TWO), "local", { host: "nope" }), /isn't in the hosts file/);
  assert.throws(() => p.move(parse(`${TWO}4.4.4.4 api.test\n`), "staging", { host: "api.test" }), /already points to 10\.0\.0\.5 in profile staging/);
});

test("edits go where the name is, and ask when that isn't clear", () => {
  const note = (s: string, host: string, profile?: string) => text(p.edit(parse(s), { host }, { profile }, (part) => d.note(part, { host }, "N")));
  assert.match(note(TWO, "other.test"), /^1\.1\.1\.1 other\.test # N$/m);
  assert.match(note(TWO, "db.test"), /^# 10\.0\.0\.5 web\.test db\.test # N$/m);
  assert.throws(() => note(TWO, "api.test"), says(/\| --profile local \| --profile staging/));
  assert.throws(() => note(`10.0.0.5 api.test\n${block("s", "# 10.0.0.5 api.test")}`, "api.test"), says(/no profile and profile s.*\| --profile none \| --profile s/));
  assert.match(note(TWO, "api.test", "staging"), /^# 10\.0\.0\.5 api\.test # N$/m);
  assert.throws(() => note(TWO, "other.test", "local"), /isn't in profile local/);
  const s = `1.1.1.1 a\n${block("x", "# 2.2.2.2 a")}`;
  assert.equal(note(s, "a", "none"), s.replace("1.1.1.1 a", "1.1.1.1 a # N"));
});

test("set and remove work in a profile that's off without switching it on", () => {
  const edit = (host: string, profile: string, change: (part: d.Doc) => d.Doc) => text(p.edit(parse(TWO), { host }, { profile, adds: true }, change));
  assert.equal(edit("api.test", "staging", (x) => d.set(x, "10.0.0.9", "api.test")), TWO.replace("# 10.0.0.5 api.test", "# 10.0.0.9 api.test"));
  assert.equal(edit("web.test", "staging", (x) => d.remove(x, { host: "web.test" })), TWO.replace("web.test db.test", "db.test"));
  assert.match(edit("new.test", "staging", (x) => d.set(x, "10.0.0.9", "new.test")), /# n\n# 10\.0\.0\.9 new\.test\n# hostedit:end/);
});

test("delete takes the whole block and nothing else", () => {
  assert.equal(text(p.drop(parse(`a\n${block("x", "1.1.1.1 q", "# words")}b\n`), "x")), "a\nb\n");
});

test("whatever is done to profiles, everything outside them keeps its bytes", () => {
  let seed = 1;
  const pick = <T>(items: readonly T[]): T => items[(seed = (seed * 48271) % 2147483647) % items.length]!;
  const hosts = ["a", "b", "c", "e"] as const;
  const ips = ["1.1.1.1", "2.2.2.2", "::1"] as const;
  const outsideOf = (doc: d.Doc) => {
    const { profiles } = p.scan(doc);
    return doc.lines.filter((_, i) => !profiles.some((x) => i >= x.start && i <= x.end)).map((l) => l.text + l.eol).join("");
  };
  let done = 0;
  for (let round = 0; round < 3000; round++) {
    const eol = pick(["\n", "\r\n"]);
    const line = () => `${pick(["", "# ", "#", "  "])}${pick(ips)}${pick([" ", "\t"])}${pick(hosts)}${pick(["", ` ${pick(hosts)}`, "  # note"])}`;
    const lines = [`9.9.9.9 z`, "# prose", ...["x", "y"].flatMap((name) => [`# hostedit:profile ${name}`, ...Array.from({ length: pick([0, 1, 2, 3]) }, line), "# hostedit:end", pick(["", "5.5.5.5 w # end"])])];
    let doc = parse(lines.join(eol) + eol);
    const before = outsideOf(doc);
    for (let step = 0; step < 4; step++) {
      const [host, ip, name] = [pick(hosts), pick(ips), pick(["x", "y"])];
      try {
        doc = pick([
          () => p.use(doc, name),
          () => p.use(doc, null),
          () => p.add(doc, name, ip, host, pick(["", "n"])),
          () => p.edit(doc, { host }, { profile: name, adds: true }, (part) => d.set(part, ip, host)),
          () => p.edit(doc, { host }, { profile: name }, (part) => d.remove(part, { host })),
          () => p.edit(doc, { host }, { profile: name }, (part) => d.note(part, { host }, "m")),
        ])();
        done++;
      } catch (e) {
        if ((e as Error).name === "TypeError") throw e;
      }
      assert.equal(outsideOf(doc), before);
      // What's in memory is what would be read back, and at most one profile that `use` touched is on.
      assert.deepEqual(d.parse(d.serialize(doc)), doc);
      assert.deepEqual(p.scan(doc).issues, []);
    }
  }
  assert.ok(done > 5000, `${done} changes`);
});

test("a large block list stays quick with profiles in the file", () => {
  const doc = parse(Array.from({ length: 150_000 }, (_, i) => `0.0.0.0 h${i}.test\n`).join("") + TWO);
  const started = performance.now();
  assert.match(text(p.use(doc, "staging")), /^10\.0\.0\.5 api\.test$/m);
  p.edit(doc, { host: "h5.test" }, { profile: undefined }, (part) => d.note(part, { host: "h5.test" }, "n"));
  assert.ok(performance.now() - started < 10_000);
});
