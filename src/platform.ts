/** Where the hosts file lives, and how to get the rights to change it. */
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { win32 } from "node:path";
import { CliError, EXIT, PermissionError } from "./errors.ts";

type Env = Record<string, string | undefined>;

export const systemRoot = (env: Env): string => env["SystemRoot"] ?? env["SYSTEMROOT"] ?? "C:\\Windows";

/**
 * Windows lets an administrator move the folder through the registry:
 * HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters, DataBasePath.
 */
export function parseDataBasePath(regOutput: string, env: Env): string | null {
  const m = /^\s*DataBasePath\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im.exec(regOutput);
  if (!m) return null;
  const upper = Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]));
  const folder = m[1]!.replace(/%([^%]+)%/g, (all, name: string) => upper[name.toUpperCase()] ?? all);
  return win32.isAbsolute(folder) && !folder.includes("%") ? folder : null;
}

export function defaultHostsPath(platform: NodeJS.Platform = process.platform, env: Env = process.env): string {
  if (platform !== "win32") return "/etc/hosts";
  const system32 = win32.join(systemRoot(env), "System32");
  const reg = spawnSync(
    win32.join(system32, "reg.exe"),
    ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters", "/v", "DataBasePath"],
    { encoding: "utf8", windowsHide: true },
  );
  const folder = parseDataBasePath(reg.stdout ?? "", env) ?? win32.join(system32, "drivers", "etc");
  return win32.join(folder, "hosts");
}

/** Administrator rights don't get past the read-only attribute, so say so up front. */
export function assertNotReadOnly(path: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === "win32" && (statSync(path).mode & 0o222) === 0) {
    throw new PermissionError(`${path} is marked read-only.\nClear that in an administrator terminal: attrib -r "${path}"`);
  }
}

export function permissionHint(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32"
    ? "-e opens the Windows administrator prompt. To always do that, set HOSTEDIT_ELEVATE=1.\n" +
        "If this terminal has administrator rights already, security software may be guarding the file."
    : "-e runs it through sudo. To always do that, set HOSTEDIT_ELEVATE=1.";
}

/** Quotes one argument the way Windows programs split their command line. */
export function quoteWindowsArg(arg: string): string {
  if (arg !== "" && !/[\s"]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

/** PowerShell also ends a single-quoted string at a curly quote. */
const psString = (s: string): string => `'${s.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;

export const UAC_REFUSED = 223;
export const TIMER_FAILED = "The hosts file was changed, but the system timer for its end times couldn't be set, so nothing turns those entries off by itself.";

export function elevationScript(program: string, args: string[]): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "try {",
    `  $p = Start-Process -FilePath ${psString(program)} -ArgumentList ${psString(args.map(quoteWindowsArg).join(" "))}` +
      " -Verb RunAs -WindowStyle Hidden -Wait -PassThru",
    "  exit $p.ExitCode",
    `} catch { exit ${UAC_REFUSED} }`,
  ].join("\n");
}

/** Runs hostedit again with administrator rights and waits for it. */
export function runElevated(program: string, args: string[], platform: NodeJS.Platform = process.platform, env: Env = process.env): void {
  const { status, error } =
    platform === "win32"
      ? spawnSync(
          win32.join(systemRoot(env), "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
          [
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            Buffer.from(elevationScript(program, args), "utf16le").toString("base64"),
          ],
          { stdio: "ignore", windowsHide: true },
        )
      : spawnSync("sudo", ["--", program, ...args], { stdio: "inherit" });
  if (error) throw new PermissionError(`Couldn't ask for administrator rights: ${error.message}`);
  if (status === 0) return;
  if (platform === "win32" && status === UAC_REFUSED) {
    throw new PermissionError("Administrator rights weren't given, so nothing was changed.");
  }
  if (status === EXIT.permission && platform === "win32") {
    throw new PermissionError("Windows refused the change even with administrator rights. Security software may be guarding the file.");
  }
  if (status === EXIT.timer) throw new CliError(TIMER_FAILED, EXIT.timer);
  if (status === EXIT.changed) throw new CliError("Something changed in the meantime, so nothing was written. Run the command again.", EXIT.changed);
  throw new CliError("The change wasn't made with administrator rights.", EXIT.permission);
}
