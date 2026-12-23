import assert from "node:assert/strict";
import { test } from "node:test";
import { displayWidth, table, wrap, type Column } from "../src/table.ts";

const plain = (_: string, text: string): string => text;
const columns: Column[] = [{ title: "Host", min: 6 }, { title: "Extra", optional: true }, { title: "IP" }];
const rows = (...r: string[][]) => r.map((cells) => cells.map((text) => ({ text })));

test("draws a table as wide as its content", () => {
  assert.deepEqual(table(columns, rows(["a.test\nb.test", "x", "1.1.1.1"]), 80, plain), [
    "┌────────┬───────┬─────────┐",
    "│ Host   │ Extra │ IP      │",
    "├────────┼───────┼─────────┤",
    "│ a.test │ x     │ 1.1.1.1 │",
    "│ b.test │       │         │",
    "└────────┴───────┴─────────┘",
  ]);
});

test("never goes past the terminal, and loses no text", () => {
  const long = "a-very-long-host-name.example.test";
  for (let width = 22; width < 70; width++) {
    const lines = table(columns, rows([long, "x", "1.1.1.1"]), width, plain)!;
    assert.ok(lines.every((l) => displayWidth(l) === displayWidth(lines[0]!) && displayWidth(l) <= width), `width ${width}`);
    assert.equal(lines.slice(3, -1).map((l) => l.split("│")[1]!.trim()).join(""), long);
  }
  assert.equal(table(columns, rows([long, "x", "1.1.1.1"]), 15, plain), null);
});

test("wraps at spaces first", () => {
  assert.deepEqual(wrap("one two three", 7), ["one two", "three"]);
  assert.deepEqual(wrap("", 5), [""]);
});

test("counts wide and combining characters", () => {
  assert.equal(displayWidth("日本"), 4);
  assert.equal(displayWidth("e\u0301"), 1);
  assert.equal(displayWidth("Größe"), 5);
});
