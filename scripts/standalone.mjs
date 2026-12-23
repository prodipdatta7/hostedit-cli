// Builds one program that runs without Node installed, for the system and
// processor this runs on: build/hostedit, or build/hostedit.exe on Windows.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 25 || (major === 25 && minor < 5)) {
  console.error(`This needs Node.js 25.5 or newer, for --build-sea. This is ${process.version}.`);
  process.exit(1);
}

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
rmSync("build", { recursive: true, force: true });
mkdirSync("build");
const output = process.platform === "win32" ? "build/hostedit.exe" : "build/hostedit";

await build({ entryPoints: ["src/cli.ts"], outfile: "build/hostedit.mjs", bundle: true, platform: "node", format: "esm", target: "node26" });
writeFileSync(
  "build/sea.json",
  JSON.stringify({
    main: "build/hostedit.mjs",
    mainFormat: "module",
    output,
    assets: { "package.json": "package.json" },
    disableExperimentalSEAWarning: true,
    useCodeCache: true,
    // NODE_OPTIONS could otherwise load other code into a run with administrator rights.
    execArgvExtension: "none",
  }),
);
execFileSync(process.execPath, ["--build-sea", "build/sea.json"], { stdio: "inherit" });
// macOS on Apple silicon runs nothing unsigned. This signature names nobody.
if (process.platform === "darwin") execFileSync("codesign", ["--force", "--sign", "-", output], { stdio: "inherit" });
console.log(`${output}: ${Math.round(statSync(output).size / 1e6)} MB, Node.js ${process.version}, ${process.platform} ${process.arch}`);
