import assert from "node:assert/strict";
import { test } from "node:test";
import { lay, quote, rebuild } from "../src/explain.ts";

const OPTIONS = { file: { type: "string", short: "f" }, comment: { type: "string", short: "c" }, elevate: { type: "boolean", short: "e" }, ip: { type: "string" }, profile: { type: "string", short: "p" }, all: { type: "boolean" }, expect: { type: "string" } } as const;
const allowed = (command: string): string[] => (command === "use" ? ["file", "elevate"] : ["file", "elevate", "comment", "ip", "profile"]);
const again = (argv: string[], attempt: Parameters<typeof rebuild>[3], platform: NodeJS.Platform = "linux") => rebuild(argv, OPTIONS, allowed, attempt, platform);

test("a suggestion is the typed command with the fix in it", () => {
  assert.equal(again(["enable", "a.test"], { with: ["-e"] }), "hostedit enable a.test -e");
  assert.equal(again(["enabel", "a.test", "-f", "my hosts"], { swap: ["enabel", "enable"] }), 'hostedit enable a.test -f "my hosts"');
  assert.equal(again(["use", "Stagin"], { swap: ["stagin", "staging"] }), "hostedit use staging");
  assert.equal(again(["note", "a", "x", "--profile=stagin"], { swap: ["--profile", "--profile"] }), null);
  assert.equal(again(["add", "--commnt=hi there", "1.1.1.1", "a"], { swap: ["--commnt", "--comment"] }), 'hostedit add 1.1.1.1 a --comment "hi there"');
  assert.equal(again(["enable", "a"], { swap: ["b", "c"] }), null);
});

test("another command keeps only the options it has, and none twice", () => {
  assert.equal(again(["enable", "a", "-e", "--ip", "1.1.1.1", "-c", "x"], { run: ["use", "staging"] }), "hostedit use staging -e");
  assert.equal(again(["enable", "a", "--ip", "1.1.1.1"], { run: ["disable", "a"], with: ["--ip", "2.2.2.2"] }), "hostedit disable a --ip 2.2.2.2");
  assert.equal(again(["enable", "a", "--expect", "abc"], { with: ["--all"] }), "hostedit enable a --all");
  assert.equal(again(["note", "a", "--", "-x"], { with: ["-e"] }), "hostedit -e -- note a -x");
});

test("a suggestion is safe to paste, whatever is in the file", () => {
  assert.equal(quote("api.test"), "api.test");
  assert.equal(quote("::1"), "::1");
  assert.equal(quote("RIQS project"), '"RIQS project"');
  assert.equal(quote("it's"), '"it\'s"');
  assert.equal(quote(""), '""');
  assert.equal(quote("@riqs"), '"@riqs"');
  assert.equal(quote("a,b"), '"a,b"');
  assert.equal(quote("C:\\my files\\hosts", "win32"), '"C:\\my files\\hosts"');
  for (const bad of ["$(id)", "`id`", "a;id", "a&b", "a|b", "$HOME", 'say "hi"']) {
    assert.match(quote(bad, "linux"), /^(["']).*\1$/s, bad);
    assert.doesNotMatch(quote(bad, "linux"), /^".*[$`].*"$/, bad);
    assert.doesNotMatch(quote(bad, "win32"), /^".*[$`].*"$/, bad);
  }
  assert.equal(quote("it's $1", "linux"), "'it'\\''s $1'");
  assert.equal(quote("it's $1", "win32"), "'it''s $1'");
});

const plain = (_: string, text: string) => text;

test("a person sees layers, and a script sees lines", () => {
  const e = { message: "It failed.\nNothing was changed.", change: ["- a", "+ b"], suggestions: ["hostedit x -e"], tip: "One.\nTwo." };
  assert.deepEqual(lay(e, true, plain), ["✗ It failed.", "  Nothing was changed.", "", "  The change you asked for", "    - a", "    + b", "", "  Try this", "    hostedit x -e", "", "  One.", "  Two."]);
  assert.deepEqual(lay(e, false, plain), ["hostedit: It failed.", "Nothing was changed.", "Try: hostedit x -e", "One.\nTwo."]);
  assert.deepEqual(lay({ message: "No.", suggestions: [] }, true, plain), ["✗ No."]);
  const examples = { message: "More.", syntax: ["hostedit x <y>"], suggestions: ["hostedit x 1", "hostedit x 2"], examples: true };
  assert.deepEqual(lay(examples, true, plain), ["✗ More.", "", "  How it's written", "    hostedit x <y>", "", "  For example", "    hostedit x 1", "    hostedit x 2"]);
  assert.deepEqual(lay(examples, false, plain).slice(1), ["Usage: hostedit x <y>", "Example: hostedit x 1", "Example: hostedit x 2"]);
});
