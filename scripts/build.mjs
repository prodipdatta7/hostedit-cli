// Turns src/*.ts into dist/*.js with Node alone. dist is committed, so that
// npm can install straight from GitHub, where nothing gets built.
import * as fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const src = new URL("../src/", import.meta.url);
const dist = new URL("../dist/", import.meta.url);
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist);
for (const name of fs.readdirSync(src).filter((n) => n.endsWith(".ts"))) {
  const js = stripTypeScriptTypes(fs.readFileSync(new URL(name, src), "utf8"));
  // Whole-line imports only, which is the only form the source uses.
  const linked = js.replace(/^(import .* from "\.\/[\w-]+)\.ts";/gm, '$1.js";').replace(/[ \t]+$/gm, "");
  fs.writeFileSync(new URL(name.replace(/\.ts$/, ".js"), dist), linked);
}
