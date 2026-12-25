/** Shell completion: the scripts for each shell, and the suggestions they ask hostedit for. */
import { aliasOf, type Doc } from "./document.ts";
import { INTERNAL } from "./errors.ts";
import { NONE, owners, scan } from "./profiles.ts";
import { scan as scanProjects } from "./projects.ts";
import { hostProblem } from "./validate.ts";

/** What the program can be called by, as in package.json. */
export const NAMES = ["hostedit", "hed", "hst"];

/**
 * Every script runs `hostedit __complete <earlier words> .<current word>` and
 * offers the lines it prints. The dot keeps the last word from being empty,
 * because Windows PowerShell drops empty arguments.
 */
const SCRIPTS: Record<string, string[]> = {
  bash: [
    "# hostedit completion for bash. Add this line to ~/.bashrc:",
    '#   eval "$(hostedit completion bash)"',
    "_hostedit() {",
    "  local words cur keep IFS=$' \\t\\n'",
    '  read -ra words <<< "${COMP_LINE:0:COMP_POINT}"',
    '  cur=""',
    '  case "${COMP_LINE:0:COMP_POINT}" in',
    '    *[[:space:]]) ;;',
    '    *) cur="${words[${#words[@]}-1]}"; unset "words[${#words[@]}-1]" ;;',
    "  esac",
    "  # Not a slice: the bash that macOS has glues the words of one together here.",
    '  unset "words[0]"',
    "  IFS=$'\\n'",
    '  COMPREPLY=($("$1" __complete "${words[@]}" ".$cur" 2>/dev/null))',
    "  IFS=$' \\t\\n'",
    "  # bash treats a colon as a break, so it only wants the part after the last one.",
    '  keep="${cur%"${cur##*:}"}"',
    '  if [ -n "$keep" ]; then COMPREPLY=("${COMPREPLY[@]#"$keep"}"); fi',
    "}",
    `complete -o default -F _hostedit ${NAMES.join(" ")}`,
  ],
  zsh: [
    "# hostedit completion for zsh. Add this line to ~/.zshrc, after compinit:",
    '#   eval "$(hostedit completion zsh)"',
    "_hostedit() {",
    "  local -a found",
    '  found=(${(f)"$("${words[1]}" __complete "${(@)words[2,CURRENT-1]}" ".${words[CURRENT]}" 2>/dev/null)"})',
    "  if (( ${#found} )); then compadd -- $found; else _files; fi",
    "}",
    `compdef _hostedit ${NAMES.join(" ")}`,
  ],
  fish: [
    "# hostedit completion for fish. Save it once:",
    "#   hostedit completion fish > ~/.config/fish/conf.d/hostedit.fish",
    "function __hostedit_complete",
    "  set -l words (commandline -opc)",
    "  set -l program $words[1]",
    "  set -e words[1]",
    '  $program __complete $words "."(commandline -ct) 2>/dev/null',
    "end",
    ...NAMES.flatMap((name) => [`complete -c ${name} -f -a '(__hostedit_complete)'`, `complete -c ${name} -s f -l file -r -F`]),
  ],
  powershell: [
    "# hostedit completion for PowerShell. Add this line to the file that $PROFILE names:",
    "#   hostedit completion powershell | Out-String | Invoke-Expression",
    `Register-ArgumentCompleter -Native -CommandName ${NAMES.join(", ")} -ScriptBlock {`,
    "  param($current, $ast, $position)",
    "  $words = @($ast.CommandElements | Select-Object -Skip 1 | Where-Object { $_.Extent.EndOffset -lt $position } | ForEach-Object {",
    "    if ($_ -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $_.Value } else { $_.Extent.Text }",
    "  })",
    "  & $ast.GetCommandName() __complete @words \".$current\" 2>$null | ForEach-Object {",
    "    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)",
    "  }",
    "}",
  ],
};

export const SHELLS: readonly string[] = Object.keys(SCRIPTS);
export const script = (shell: string): string | null => (Object.hasOwn(SCRIPTS, shell) ? `${SCRIPTS[shell]!.join("\n")}\n` : null);

export type Setup = {
  commands: Readonly<Record<string, readonly string[]>>;
  aliases: Readonly<Record<string, string>>;
  /** Options that take a value, by every spelling: "-f" and "--file" are both "file". */
  valued: Readonly<Record<string, string>>;
  read: (file: string | undefined) => Doc;
  backups: (file: string | undefined) => string[];
};

/** More than anyone can choose from, and a block list has far more. */
const MOST = 500;

/** What could come next, given the words before the current one. */
export function complete(words: readonly string[], current: string, setup: Setup): string[] {
  const args: string[] = [];
  const flags = new Set<string>();
  let file: string | undefined;
  let waiting: string | undefined;
  for (const word of words) {
    const inline = /^(--[a-z-]+)=(.*)$/s.exec(word);
    if (waiting !== undefined) {
      if (waiting === "file") file = word;
      waiting = undefined;
    } else if (inline) {
      if (inline[1] === "--file") file = inline[2];
    } else if (Object.hasOwn(setup.valued, word)) {
      waiting = setup.valued[word];
    } else if (/^-./.test(word)) {
      flags.add(word);
    } else {
      args.push(word);
    }
  }

  const typed = current.toLowerCase();
  const offer = (found: Iterable<string>): string[] => {
    const chosen = new Set<string>();
    for (const item of found) {
      if (chosen.size >= MOST) break;
      if (item.toLowerCase().startsWith(typed) && !args.includes(item)) chosen.add(item);
    }
    return [...chosen];
  };
  const [first, ...rest] = args;
  const command = first === undefined ? undefined : (setup.aliases[first] ?? first);
  const lines = (...kinds: string[]) => setup.read(file).lines.filter((l) => kinds.includes(l.kind));
  // Only names that pass the rules: anything else in the file could be code to a shell.
  const hosts = (...kinds: string[]): string[] => lines(...kinds).flatMap((l) => l.hosts.filter((h) => hostProblem(h) === null));

  // What an entry can be called by. Notes aren't offered, since they'd need quotes.
  const entries = (...kinds: string[]): string[] => [...lines(...kinds).flatMap((l) => aliasOf(l) ?? []), ...hosts(...kinds)];

  if (waiting === "ip") return offer(lines("entry", "disabled").filter((l) => rest.length === 0 || [aliasOf(l), ...l.hosts].some((name) => name !== null && rest.includes(name))).map((l) => l.ip));
  const names = (): string[] => scan(setup.read(file)).profiles.map((p) => p.name);
  if (waiting === "profile") return offer([...names(), NONE]);
  if (waiting !== undefined) return [];
  if (command === undefined) return offer(typed.startsWith("-") ? ["--help", "--version"] : Object.keys(setup.commands));
  if (!Object.hasOwn(setup.commands, command)) return [];
  if (typed.startsWith("-")) return offer([...setup.commands[command]!.filter((o) => !INTERNAL.includes(o)), "help"].map((o) => `--${o}`));
  switch (command) {
    case "add":
    case "set":
      if (rest.length === 0) return offer(["127.0.0.1", ...lines("entry").map((l) => l.ip)]);
      return command === "set" ? offer(entries("entry")) : [];
    case "remove":
      return offer(flags.has("--all") || flags.has("-a") ? entries("entry", "disabled") : entries("entry"));
    case "disable":
      return offer(entries("entry"));
    case "enable": {
      // One in a profile that's off comes back with "use", not with this.
      const doc = setup.read(file);
      const owner = owners(doc);
      const ready = doc.lines.filter((l, i) => l.kind === "disabled" && (!owner[i] || owner[i].on));
      return offer(ready.flatMap((l) => [aliasOf(l) ?? [], l.hosts.filter((h) => hostProblem(h) === null)].flat()));
    }
    case "unapply":
      return rest.length === 0 ? offer(scanProjects(setup.read(file)).projects.map((p) => p.name)) : [];
    case "export":
    case "use":
      return rest.length === 0 ? offer(names()) : [];
    case "profile":
      if (rest.length === 0) return offer(["list", "show", "move", "delete"]);
      if (rest.length === 1) return rest[0] === "list" ? [] : offer(names());
      return rest[0] === "move" ? offer(entries("entry", "disabled")) : [];
    case "doctor":
    case "note":
    case "alias":
      return rest.length === 0 ? offer(entries("entry", "disabled")) : [];
    case "restore":
      return rest.length === 0 ? offer(setup.backups(file)) : [];
    case "completion":
      return rest.length === 0 ? offer(SHELLS) : [];
    default:
      return [];
  }
}
