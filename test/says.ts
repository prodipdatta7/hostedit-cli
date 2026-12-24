/** For assert.throws: checks an error's message together with the commands it suggests. */
import assert from "node:assert/strict";
import { CliError } from "../src/errors.ts";

export const says = (pattern: RegExp) => (e: unknown): true => {
  assert.ok(e instanceof CliError, String(e));
  const tries = (e.help.tries ?? []).map((t) => [...(t.run ?? []), ...(t.with ?? []), ...(t.swap ?? [])].join(" "));
  assert.match([e.message, ...tries].join(" | ").replaceAll("\n", " "), pattern);
  return true;
};
