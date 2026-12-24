// Builds one program that runs without Node installed, for the system and
// processor this runs on: build/hostedit, or build/hostedit.exe on Windows.
// Also packs it for a release, such as build/hostedit-linux-x64.tar.gz.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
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

const windows = process.platform === "win32";
const system = { win32: "windows", darwin: "macos" }[process.platform] ?? process.platform;
const archive = `hostedit-${system}-${process.arch}.${windows ? "zip" : "tar.gz"}`;
// The program contains Node.js, whose license has to travel with it.
copyFileSync(join(dirname(process.execPath), windows ? "LICENSE" : "../LICENSE"), "build/LICENSE-nodejs.txt");
copyFileSync("LICENSE", "build/LICENSE.txt");
// The shorter names only point to the program, as a copy would add its whole size again.
const short = Object.keys(JSON.parse(readFileSync("package.json", "utf8")).bin).filter((name) => name !== "hostedit");
const links = short.map((name) => (windows ? `${name}.cmd` : name));
for (const link of links) {
  if (windows) writeFileSync(`build/${link}`, '@"%~dp0hostedit.exe" %*\r\n');
  else symlinkSync("hostedit", `build/${link}`);
}
// Windows' own tar writes zip files; one found on the PATH may not.
const tar = windows ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
execFileSync(tar, [windows ? "-acf" : "-czf", archive, basename(output), ...links, "LICENSE.txt", "LICENSE-nodejs.txt"], { cwd: "build", stdio: "inherit" });
console.log(`build/${archive}: ${Math.round(statSync(`build/${archive}`).size / 1e6)} MB`);
console.log(`${output}: ${Math.round(statSync(output).size / 1e6)} MB, Node.js ${process.version}, ${process.platform} ${process.arch}`);
