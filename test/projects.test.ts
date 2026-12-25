import assert from "node:assert/strict";
import { test } from "node:test";
import * as d from "../src/document.ts";
import * as profiles from "../src/profiles.ts";
import * as p from "../src/projects.ts";
import { says } from "./says.ts";

const parse = (s: string) => d.parse(Buffer.from(s));
const text = (doc: d.Doc) => d.serialize(doc).toString("utf8");
const read = (...lines: string[]) => p.read(Buffer.from(lines.join("\n")), (h) => h === "localhost" || h === "my-computer", "linux");
const shop = (...lines: string[]) => read("# hostedit:project shop", ...lines);
const block = (name: string, ...lines: string[]) => [`# hostedit:project ${name}`, ...lines, "# hostedit:project-end", ""].join("\n");

test("a project file is read with its aliases and notes, and comments are left behind", () => {
  assert.deepEqual(read("\ufeff# About us", "", "#hostedit:project Shop\r", "127.0.0.1\tShop.test api.test # @shop Café ☕\r", "# 1.1.1.1 off.test", "::1 shop.test"), {
    name: "shop",
    entries: [
      { ip: "127.0.0.1", hosts: ["shop.test", "api.test"], alias: "shop", note: "Café ☕" },
      { ip: "::1", hosts: ["shop.test"], alias: null, note: "" },
    ],
  });
});

test("a project file with anything wrong in it is refused as a whole", () => {
  const ok = "127.0.0.1 fine.test";
  assert.throws(() => read(ok), /doesn't name its project/);
  assert.throws(() => read("# hostedit:project"), /Line 1 .*needs a project name/);
  assert.throws(() => read("# hostedit:project ../../etc"), /needs a project name/);
  assert.throws(() => shop("# hostedit:project two"), /Line 2 .*second project/);
  assert.throws(() => shop(ok, "<html>"), /Line 3 .*isn't an entry/);
  assert.throws(() => shop(ok, "10.0.0.1 localhost"), /sets localhost, which this computer relies on/);
  assert.throws(() => shop("10.0.0.1 a.test MY-Computer"), /sets my-computer/);
  assert.throws(() => shop("127.0.0.1 a.test", "127.0.0.2 A.test"), /sends a\.test to 127\.0\.0\.2, but an earlier line says 127\.0\.0\.1/);
  for (const c of ["\x1b[2K", "\u202e", "\u200b", "\r1.1.1.1 b.test"]) assert.throws(() => shop(`127.0.0.1 a.test # x${c}y`), /Nothing was changed|isn't an entry/, JSON.stringify(c));
  assert.throws(() => shop("127.0.0.1 a.test # \0"), /isn't plain text/);
  assert.throws(() => shop("127.0.0.1 a.test$(id)"), /Nothing was changed/);
  assert.throws(() => shop("127.0.0.1 аpple.test"), /Nothing was changed/);
  assert.throws(() => shop(`127.0.0.1 a.test # ${"x".repeat(70_000)}`), /too big/);
  assert.throws(() => shop(...Array.from({ length: 501 }, (_, i) => `127.0.0.1 h${i}.test`)), /more than 500 names/);
  assert.equal(shop(...Array.from({ length: 500 }, (_, i) => `127.0.0.1 h${i}.test`)).entries.length, 500);
});

test("apply and drop give back the same bytes, with any line ending", () => {
  const project = shop("127.0.0.1 a.test b.test # @a Café", "::1 a.test");
  for (const s of ["127.0.0.1 localhost\n", "127.0.0.1 localhost\r\n# x\r\n", "127.0.0.1 localhost", "\ufeff1.1.1.1 z\n\n", "", "# caf\xe9 \xff\n"]) {
    const before = d.parse(Buffer.from(s, "latin1"));
    const on = d.parse(d.serialize(p.apply(before, project).doc));
    assert.deepEqual(p.scan(on), { projects: [{ name: "shop", start: on.lines.length - 4 - (on.lines.at(-1)!.text === "" ? 1 : 0), end: on.lines.length - 1 - (on.lines.at(-1)!.text === "" ? 1 : 0) }], issues: [] });
    assert.match(text(on), /^127\.0\.0\.1 a\.test b\.test # @a Café\r?$/m);
    assert.equal(text(p.apply(on, project).doc), text(on), "applying again changes nothing");
    assert.deepEqual(d.serialize(p.drop(on, "shop")), d.serialize(before));
  }
});

test("applying a changed file replaces the block and nothing else", () => {
  const doc = parse(`1.1.1.1 x\n${block("shop", "127.0.0.1 old.test", "# 127.0.0.1 a.test")}2.2.2.2 y\n${block("blog", "127.0.0.1 blog.test")}`);
  const after = p.apply(doc, shop("127.0.0.1 a.test")).doc;
  assert.equal(text(after), `1.1.1.1 x\n${block("shop", "127.0.0.1 a.test")}2.2.2.2 y\n${block("blog", "127.0.0.1 blog.test")}`);
  assert.equal(text(p.apply(doc, shop()).doc), `1.1.1.1 x\n2.2.2.2 y\n${block("blog", "127.0.0.1 blog.test")}`, "a file without entries takes the block out");
  assert.throws(() => p.drop(doc, "shp"), says(/isn't in the hosts file\. There is: shop, blog\. \| shp shop/));
});

test("what is there already is left out, and a clash is refused", () => {
  const doc = parse("127.0.0.1 A.test # mine\n10.0.0.1 db.test\n# 9.9.9.9 off.test\n");
  const some = p.apply(doc, shop("127.0.0.1 a.test b.test", "127.0.0.1 off.test"));
  assert.deepEqual(some.present, ["a.test"]);
  assert.match(text(some.doc), /project shop\n127\.0\.0\.1 b\.test\n127\.0\.0\.1 off\.test\n/);
  const all = p.apply(doc, shop("127.0.0.1 a.test"));
  assert.equal(text(all.doc), text(doc), "no empty block");
  assert.throws(() => p.apply(doc, shop("127.0.0.1 db.test")), says(/db\.test to point to 127\.0\.0\.1, but line 2 says 10\.0\.0\.1.*\| disable db\.test --ip 10\.0\.0\.1/));
  const used = parse("# hostedit:profile dev\n5.5.5.5 a.test\n# hostedit:end\n");
  assert.throws(() => p.apply(used, shop("127.0.0.1 a.test")), says(/\(profile dev\).*\| use --none/));
  // Two projects can share a name, as long as they agree.
  const two = parse(block("blog", "127.0.0.1 a.test"));
  assert.deepEqual(p.apply(two, shop("127.0.0.1 a.test")).present, ["a.test"]);
  assert.throws(() => p.apply(two, shop("127.0.0.2 a.test")), /line 2 says 127\.0\.0\.1/);
  assert.ok(p.apply(two, shop("::1 a.test")).doc !== two, "IPv6 is a separate answer");
});

test("a project never takes over an alias", () => {
  const doc = parse("1.1.1.1 mine.test # @api\n");
  const r = p.apply(doc, shop("127.0.0.1 a.test web # @api note", "127.0.0.1 b.test # @web", "127.0.0.1 c.test # @c", "127.0.0.1 d.test # @c"));
  assert.deepEqual(r.taken, ["api", "web", "c"]);
  assert.match(text(r.doc), /a\.test web # note\n127\.0\.0\.1 b\.test\n127\.0\.0\.1 c\.test # @c\n127\.0\.0\.1 d\.test\n/);
  assert.throws(() => p.apply(doc, shop("127.0.0.1 api")), says(/you use that as an alias.*\| alias api --clear/));
});

test("addresses on the internet are pointed out until they have been agreed to", () => {
  const project = shop("127.0.0.1 a.test", "192.168.1.5 b.test", "0.0.0.0 ads.test", "8.8.8.8 bank.test");
  const first = p.apply(parse(""), project);
  assert.deepEqual(first.exposed, ["8.8.8.8 bank.test"]);
  assert.deepEqual(p.apply(d.parse(d.serialize(first.doc)), project).exposed, []);
  assert.deepEqual(p.apply(first.doc, shop("8.8.4.4 bank.test")).exposed, ["8.8.4.4 bank.test"]);
});

test("damaged blocks are reported, and stop changes to projects", () => {
  const broken: [string, RegExp][] = [
    ["# hostedit:project shop\n127.0.0.1 a.test\n", /has no "# hostedit:project-end"/],
    ["# hostedit:project-end\n", /without a project before it/],
    [`# hostedit:project shop\n${block("blog")}`, /before the next one starts/],
    [block("shop") + block("shop"), /already a project "shop"/],
    [block("no good"), /isn't a valid project name/],
    [`# hostedit:profile dev\n${block("shop")}# hostedit:end\n`, /overlap/],
  ];
  for (const [s, message] of broken) {
    assert.match(p.scan(parse(s)).issues.map((i) => i.message).join("; "), message);
    assert.throws(() => p.apply(parse(s), shop("127.0.0.1 z.test")), /can't be changed until this is fixed/);
    assert.throws(() => p.drop(parse(s), "shop"), /can't be changed until this is fixed/);
  }
});

test("projects and profiles stay out of each other's way", () => {
  const s = "# hostedit:profile dev\n127.0.0.1 dev.test\n# hostedit:end\n";
  const doc = p.apply(parse(s), shop("127.0.0.1 a.test")).doc;
  assert.deepEqual(profiles.scan(doc).issues, []);
  const off = profiles.use(doc, null);
  assert.deepEqual(p.owners(off).filter(Boolean), ["shop"]);
  assert.equal(text(p.drop(profiles.use(off, "dev"), "shop")), s);
});

test("an exported file reads back as the same entries", () => {
  const lines = parse("127.0.0.1\ta.test b.test\t# @a Café\n# 10.0.0.1 c.test\n").lines.filter((l) => l.kind !== "other");
  const made = p.write("shop", lines);
  assert.match(made, /^# hostedit:project shop\n# .*hostedit apply\n/);
  assert.deepEqual(p.read(Buffer.from(made), () => false).entries, [
    { ip: "127.0.0.1", hosts: ["a.test", "b.test"], alias: "a", note: "Café" },
    { ip: "10.0.0.1", hosts: ["c.test"], alias: null, note: "" },
  ]);
});
