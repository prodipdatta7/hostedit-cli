/** Where the hosts file lives, and how to get the rights to change it. */
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { win32 } from "node:path";
import { CliError, EXIT, PermissionError } from "./errors.js";



const systemRoot = (env     )         => env["SystemRoot"] ?? env["SYSTEMROOT"] ?? "C:\\Windows";

/**
 * Windows lets an administrator move the folder through the registry:
 * HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters, DataBasePath.
 */
export function parseDataBasePath(regOutput        , env     )                {
  const m = /^\s*DataBasePath\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im.exec(regOutput);
  if (!m) return null;
  const upper = Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]));
  const folder = m[1] .replace(/%([^%]+)%/g, (all, name        ) => upper[name.toUpperCase()] ?? all);
  return win32.isAbsolute(folder) && !folder.includes("%") ? folder : null;
}

export function defaultHostsPath(platform                  = process.platform, env      = process.env)         {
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
export function assertNotReadOnly(path        , platform                  = process.platform)       {
  if (platform === "win32" && (statSync(path).mode & 0o222) === 0) {
    throw new PermissionError(`${path} is marked read-only.\nClear that in an administrator terminal: attrib -r "${path}"`);
  }
}

export function permissionHint(platform                  = process.platform)         {
  return platform === "win32"
    ? "Add --elevate to get the Windows administrator prompt, or use a terminal opened as administrator.\n" +
        "If it already is one, security software may be guarding the file."
    : "Add --elevate to run it through sudo.";
}

/** Quotes one argument the way Windows programs split their command line. */
export function quoteWindowsArg(arg        )         {
  if (arg !== "" && !/[\s"]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

/** PowerShell also ends a single-quoted string at a curly quote. */
const psString = (s        )         => `'${s.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;

export const UAC_REFUSED = 223;

export function elevationScript(program        , args          )         {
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
export function runElevated(args          , platform                  = process.platform, env      = process.env)       {
  const { status, error } =
    platform === "win32"
      ? spawnSync(
          win32.join(systemRoot(env), "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
          [
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            Buffer.from(elevationScript(process.execPath, args), "utf16le").toString("base64"),
          ],
          { stdio: "ignore", windowsHide: true },
        )
      : spawnSync("sudo", ["--", process.execPath, ...args], { stdio: "inherit" });
  if (error) throw new PermissionError(`Couldn't ask for administrator rights: ${error.message}`);
  if (status === 0) return;
  if (platform === "win32" && status === UAC_REFUSED) {
    throw new PermissionError("Administrator rights weren't given, so nothing was changed.");
  }
  if (status === EXIT.permission && platform === "win32") {
    throw new PermissionError("Windows refused the change even with administrator rights. Security software may be guarding the file.");
  }
  if (status === EXIT.changed) throw new CliError("The hosts file changed in the meantime, so nothing was written. Run the command again.", EXIT.changed);
  throw new CliError("The change wasn't made with administrator rights.", EXIT.permission);
}
