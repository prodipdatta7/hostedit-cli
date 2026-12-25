import assert from "node:assert/strict";
import { test } from "node:test";
import { displayWidth } from "../src/table.ts";
import { endAfter, endAt, sayLeft, sayWhen, stamp } from "../src/times.ts";
import * as d from "../src/document.ts";
import { draw, type Row } from "../src/view.ts";

const plain = (_: string, text: string): string => text;
const now = new Date(2026, 11, 25, 11, 30);
const hours = (n: number) => new Date(now.getTime() + n * 3_600_000);
const row = (r: Partial<Row>): Row => ({ status: "active", hosts: ["a.test"], alias: null, ip: "127.0.0.1", pointsTo: "this computer", since: null, until: null, note: "", profile: null, project: null, ...r });

test("times are said the way people say them", () => {
  assert.equal(sayWhen(hours(-1), now), "today 10:30");
  assert.equal(sayWhen(hours(-12), now), "yesterday 23:30");
  assert.equal(sayWhen(hours(24), now), "tomorrow 11:30");
  assert.equal(sayWhen(new Date(2026, 2, 4, 5, 6), now), "4 Mar 05:06");
  assert.equal(sayWhen(new Date(2025, 2, 4, 5, 6), now), "4 Mar 2025");
  assert.deepEqual([-1, 0, 0.001, 1 / 60, 0.99, 1, 47.9, 48, 1439].map((n) => sayLeft(hours(n), now)), ["expired", "expired", "in 1 minute", "in 1 minute", "in 59 minutes", "in 1 hour", "in 47 hours", "in 2 days", "in 59 days"]);
  assert.equal(sayLeft(new Date(2027, 5, 1), now), "1 Jun 2027");
});

test("a day without a time lasts until it's over, in local time", () => {
  assert.equal(+endAt("2027-01-15", now)!, +new Date(2027, 0, 16));
  assert.equal(+endAt("2026-12-31", now)!, +new Date(2027, 0, 1));
  assert.equal(+endAt("2026-12-25", now)!, +new Date(2026, 11, 26), "today still counts");
  assert.equal(+endAt("2027-01-15 18:05", now)!, +new Date(2027, 0, 15, 18, 5));
  assert.equal(endAt("2027-01-15T18:05:00.000Z", now)!.toISOString(), "2027-01-15T18:05:00.000Z");
  assert.equal(+endAfter("90m", now), +hours(1.5));
  assert.equal(+endAfter("2w", now), +hours(336));
});

test("a time that ran out goes when the entry is turned on again, and one to come stays", () => {
  const parse = (s: string) => d.parse(Buffer.from(s));
  const at = new Date("2026-05-05T05:05Z");
  const again = (s: string) => stamp(parse("# 1.1.1.1 a\n"), parse(s), at).lines[0]!.text;
  assert.equal(again("1.1.1.1 a # (since 2026-01-01 00:00Z, until 2026-01-02 00:00Z) n\n"), "1.1.1.1 a # (since 2026-05-05 05:05Z) n");
  assert.equal(again("1.1.1.1 a # @x (until 2027-01-02 00:00Z)\n"), "1.1.1.1 a # @x (since 2026-05-05 05:05Z, until 2027-01-02 00:00Z)");
  const same = parse("1.1.1.1 a\n");
  assert.equal(stamp(same, parse("1.1.1.1 a # note\n"), at).lines[0]!.text, "1.1.1.1 a # note", "it was in use already");
});

test("each profile and project has a part of its own, and yours comes first", () => {
  const rows = [row({ project: "blog", hosts: ["blog.test"] }), row({ status: "disabled", hosts: ["off.test"] }), row({ hosts: ["on.test"] }), row({ profile: "dev", status: "disabled", hosts: ["dev.test"] })];
  const text = draw(rows, 160, now, plain)!.lines.join("\n");
  const order = ["Your entries  ● 1 of 2 on", "on.test", "off.test", "Project blog  ● on", "blog.test", "Profile dev  ○ off", "dev.test"].map((s) => text.indexOf(s));
  assert.ok(order.every((n, i) => n > (order[i - 1] ?? -1)), text);
  assert.doesNotMatch(draw([row({})], 160, now, plain)!.lines.join("\n"), /Your entries/, "one part needs no heading");
});

test("the table never goes past the window, whatever is in it", () => {
  const rows = [
    row({ hosts: ["a-rather-long-name.example.test"], alias: "long", since: hours(-1), until: hours(80), note: "Größe 日本 and more words" }),
    row({ status: "problem", ip: "2001:db8:1:2:3:4:5:6", pointsTo: "internet", until: hours(-1), project: "blog" }),
  ];
  for (let width = 20; width < 200; width++) {
    const drawn = draw(rows, width, now, plain);
    if (width >= 80) assert.ok(drawn, `width ${width}`);
    for (const l of drawn?.lines ?? []) assert.ok(displayWidth(l) === displayWidth(drawn!.lines[0]!) && displayWidth(l) <= width, `width ${width}: ${l}`);
  }
  assert.deepEqual(draw(rows, 200, now, plain)!.hidden, []);
});
