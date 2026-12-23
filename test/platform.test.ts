import assert from "node:assert/strict";
import { test } from "node:test";
import { elevationScript, parseDataBasePath, quoteWindowsArg } from "../src/platform.ts";

/** Splits a command line by the rules documented for CommandLineToArgvW. */
function split(line: string): string[] {
  const args: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (line[i] === " " || line[i] === "\t") i++;
    if (i >= line.length) break;
    let arg = "";
    let quoted = false;
    for (; i < line.length && (quoted || !/[ \t]/.test(line[i]!)); i++) {
      let slashes = 0;
      while (line[i] === "\\") {
        slashes++;
        i++;
      }
      if (line[i] === '"') {
        arg += "\\".repeat(Math.floor(slashes / 2));
        if (slashes % 2) arg += '"';
        else quoted = !quoted;
      } else {
        arg += "\\".repeat(slashes);
        i--;
        if (slashes === 0) arg += line[++i];
      }
    }
    args.push(arg);
  }
  return args;
}

test("quoted arguments come back unchanged", () => {
  const args = ["C:\\Program Files\\x\\cli.js", "add", "", 'say "hi"', "ends in slash \\", 'a\\"b c', "it's ‘fine’ $(x) `y`", "\\\\server\\share"];
  assert.deepEqual(split(args.map(quoteWindowsArg).join(" ")), args);
});

test("nothing in an argument can close the PowerShell string", () => {
  const script = elevationScript("C:\\node.exe", ["--comment=it's ’; Remove-Item x"]);
  const line = script.split("\n").find((l) => l.includes("Start-Process"))!;
  assert.match(line, /it''s ’’; Remove-Item x"' -Verb RunAs/);
});

test("reads the hosts folder from the registry output", () => {
  const reg = (v: string) => `\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\...\\Parameters\r\n    DataBasePath    REG_EXPAND_SZ    ${v}\r\n\r\n`;
  const env = { SystemRoot: "C:\\Windows" };
  assert.equal(parseDataBasePath(reg("%SystemRoot%\\System32\\drivers\\etc"), env), "C:\\Windows\\System32\\drivers\\etc");
  assert.equal(parseDataBasePath(reg("D:\\my etc"), env), "D:\\my etc");
  assert.equal(parseDataBasePath(reg("%nope%\\etc"), env), null);
  assert.equal(parseDataBasePath("", env), null);
});
