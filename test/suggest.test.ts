import assert from "node:assert/strict";
import { test } from "node:test";
import { closest } from "../src/suggest.ts";

const words = ["list", "add", "set", "remove", "disable", "enable", "check", "restore"];

test("finds the word that was meant", () => {
  for (const [typed, meant] of [["ad", "add"], ["lsit", "list"], ["REMOVE", "remove"], ["delte", null], ["rem", "remove"], ["enabel", "enable"], ["disble", "disable"], ["chekc", "check"]] as const) {
    assert.equal(closest(typed, words), meant, typed);
  }
});

test("stays quiet when nothing is close", () => {
  for (const typed of ["", "x", "frobnicate", "constructor", "help", "a".repeat(5000)]) assert.equal(closest(typed, words), null, typed);
});
