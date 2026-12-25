/** Turns an error into something to act on: what went wrong, and the command that would have worked. */
import { parseArgs } from "node:util";
import { INTERNAL, type Try } from "./errors.ts";

type Options = Readonly<Record<string, { readonly type: "string" | "boolean"; readonly short?: string }>>;

/** Quotes an argument for pasting into a shell. Anything a shell could act on ends up in quotes. */
export function quote(arg: string, platform: NodeJS.Platform = process.platform): string {
  if (/^[\w.:/=+][\w.:/=+@-]*$/.test(arg) || /^--?[a-z][a-z-]*$/.test(arg)) return arg;
  const windows = platform === "win32";
  // These still mean something between double quotes. A backslash doesn't on Windows.
  if (!(windows ? /["$`\u201c-\u201e]/ : /["$`\\!]/).test(arg)) return `"${arg}"`;
  return `'${arg.replace(/'/g, windows ? "''" : "'\\''")}'`;
}

/**
 * The command that was typed, with a change to it. Options stay, as long as the
 * new command has them, so that a suggestion does what the person was after.
 */
export function rebuild(argv: readonly string[], options: Options, allowed: (command: string) => readonly string[], attempt: Try, platform?: NodeJS.Platform): string | null {
  const swap = ([from, to]: readonly [string, string], word: string): string => {
    if (word.toLowerCase() === from.toLowerCase()) return to;
    return word.startsWith(`${from}=`) ? to + word.slice(from.length) : word;
  };
  const typed = attempt.swap ? argv.map((word) => swap(attempt.swap!, word)) : [...argv];
  if (attempt.swap && typed.every((word, i) => word === argv[i])) return null;

  const { tokens } = parseArgs({ args: typed, options, allowPositionals: true, strict: false, tokens: true });
  const words = attempt.run ?? tokens.flatMap((t) => (t.kind === "positional" ? [t.value] : []));
  const extra = attempt.with ?? [];
  const known = attempt.run ? allowed(attempt.run[0]!) : null;
  const kept = tokens.flatMap((t) => {
    if (t.kind !== "option" || INTERNAL.includes(t.name) || (known && !known.includes(t.name)) || extra.includes(`--${t.name}`)) return [];
    return t.value === undefined ? [t.rawName] : [t.rawName, String(t.value)];
  });
  const flags = [...extra, ...kept];
  const show = (parts: readonly string[]): string[] => parts.map((p) => quote(p, platform));
  const dashed = words.some((w) => w.startsWith("-"));
  return ["hostedit", ...(dashed ? [...show(flags), "--", ...show(words)] : show([...words, ...flags]))].join(" ");
}

export type Explained = {
  message: string;
  /** The change that wasn't made. */
  change?: readonly string[];
  syntax?: readonly string[];
  suggestions: readonly string[];
  /** Set when the suggestions only show what the command looks like. */
  examples?: boolean;
  tip?: string | undefined;
};

type Style = "bold" | "dim" | "red" | "green" | "cyan";

/** In layers for a person at a terminal, and in plain lines for anything else. */
export function lay(e: Explained, terminal: boolean, paint: (style: Style, text: string) => string): string[] {
  const [title, ...rest] = e.message.split("\n");
  const several = e.suggestions.length > 1;
  if (!terminal) {
    return [
      `hostedit: ${title}`,
      ...rest,
      ...(e.syntax ?? []).map((s) => `Usage: ${s}`),
      ...e.suggestions.map((s) => `${e.examples ? "Example" : "Try"}: ${s}`),
      ...(e.tip ? [e.tip] : []),
    ];
  }
  const section = (name: string, lines: readonly string[]): string[] => (lines.length > 0 ? ["", `  ${paint("dim", name)}`, ...lines.map((l) => `    ${l}`)] : []);
  return [
    `${paint("red", "✗")} ${paint("bold", title!)}`,
    ...rest.map((l) => `  ${l}`),
    ...section("The change you asked for", (e.change ?? []).map((l) => paint(l.startsWith("+") ? "green" : "red", l))),
    ...section("How it's written", e.syntax ?? []),
    ...section(e.examples ? "For example" : several ? "Try one of these" : "Try this", e.suggestions.map((s) => paint("cyan", s))),
    ...(e.tip ? ["", ...e.tip.split("\n").map((l) => `  ${paint("dim", l)}`)] : []),
  ];
}
