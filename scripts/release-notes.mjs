// Prints the changelog section for a tag such as v0.2.1. Fails if the tag, the
// package version and the changelog don't agree, which stops the release.
import { readFileSync } from "node:fs";

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const tag = process.argv[2] ?? "";
const { version } = JSON.parse(read("package.json"));
if (tag !== `v${version}`) fail(`The tag is "${tag}", but package.json says ${version}.`);
const section = read("CHANGELOG.md").split(/^## /m).find((s) => s.startsWith(`${version}\n`));
const notes = section?.slice(version.length).trim();
if (!notes) fail(`CHANGELOG.md has nothing under "## ${version}".`);
console.log(notes);
