/** Works out why a name doesn't go where the hosts file says. It only looks, and never changes anything. */
import { spawnSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { win32 } from "node:path";
import type { Doc } from "./document.ts";
import { owners } from "./profiles.ts";
import { owners as projectsOf } from "./projects.ts";
import { isLoopback, sameIp } from "./validate.ts";

export type Check = {
  name: "entry" | "clash" | "resolves" | "proxy" | "wsl" | "browser";
  /** "unknown" means it couldn't be checked, which is not the same as fine. */
  status: "ok" | "problem" | "note" | "unknown";
  message: string;
  /** What to do about it. */
  next: string | null;
};

export type Facts = {
  host: string;
  doc: Doc;
  /** Addresses the system gives for the name, none if it has no answer, or null if that couldn't be checked. */
  resolved: readonly string[] | null;
  whyNot?: string;
  /** Where a proxy is set up, in words, or null if that couldn't be checked. */
  proxies: readonly string[] | null;
  wsl: boolean;
  platform: NodeJS.Platform;
};

const FLUSH: Partial<Record<NodeJS.Platform, string>> = {
  win32: "Clear the DNS cache: ipconfig /flushdns",
  darwin: "Clear the DNS cache: sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder",
  linux: "Clear the DNS cache, if this system keeps one: resolvectl flush-caches",
};

const list = (items: readonly string[]): string => [...new Set(items)].join(" and ");

export function diagnose({ host, doc, resolved, whyNot, proxies, wsl, platform }: Facts): Check[] {
  const checks: Check[] = [];
  const add = (name: Check["name"], status: Check["status"], message: string, next: string | null = null): void => void checks.push({ name, status, message, next });
  const owner = owners(doc);
  const project = projectsOf(doc);
  const numbered = doc.lines.map((l, i) => ({ ...l, line: i + 1, profile: owner[i] ?? null, project: project[i] ?? null }));
  const named = numbered.filter((l) => l.hosts.some((h) => h.toLowerCase() === host));
  const active = named.filter((l) => l.kind === "entry");
  const disabled = named.filter((l) => l.kind === "disabled");
  const where = (lines: typeof named): string => list(lines.map((l) => `line ${l.line}${l.project ? `, from project ${l.project}` : ""}`));

  if (active.length > 0) {
    add("entry", "ok", `${host} points to ${list(active.map((l) => l.ip))} in the hosts file (${where(active)}).`);
  } else if (disabled.length > 0 && disabled.every((l) => l.profile && !l.profile.on)) {
    const names = [...new Set(disabled.map((l) => l.profile!.name))];
    add("entry", "problem", `${host} is in profile ${names.join(" and ")}, which ${names.length > 1 ? "are" : "is"} off (${where(disabled)}).`, `Turn it on: hostedit use ${names[0]}`);
  } else if (disabled.length > 0) {
    add("entry", "problem", `${host} is in the hosts file, but disabled (${where(disabled)}).`, `Turn it on: hostedit enable ${host}`);
  } else if (/(^|\.)localhost$/.test(host) && resolved?.some(isLoopback)) {
    add("entry", "ok", `There is no entry for ${host}, and it doesn't need one: this computer knows it by itself.`);
  } else {
    // Hosts files match whole names only, which people often don't expect.
    const other = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
    const near = numbered.find((l) => l.kind === "entry" && l.hosts.some((h) => h.toLowerCase() === other));
    const why = near ? ` There is one for ${other}, but hosts files match exact names only.` : "";
    add("entry", "problem", `There is no entry for ${host}.${why}`, `Add one: hostedit add ${near?.ip ?? "127.0.0.1"} ${host}`);
  }

  for (const family of [4, 6]) {
    const same = active.filter((l) => isIP(l.ip) === family);
    const odd = same.find((l) => !sameIp(l.ip, same[0]!.ip));
    if (odd) add("clash", "problem", `Line ${same[0]!.line} says ${same[0]!.ip} and line ${odd.line} says ${odd.ip}.`, `Keep one: hostedit set ${same[0]!.ip} ${host}`);
  }

  if (resolved === null) {
    add("resolves", "unknown", `Couldn't check what this computer resolves ${host} to: ${whyNot ?? "there was no answer"}.`);
  } else if (active.length === 0) {
    add("resolves", "note", resolved.length > 0 ? `Without an entry, this computer resolves ${host} to ${list(resolved)}.` : `Without an entry, this computer can't resolve ${host}.`);
  } else if (active.some((l) => resolved.some((ip) => sameIp(ip, l.ip)))) {
    const extra = resolved.filter((ip) => !active.some((l) => sameIp(ip, l.ip)));
    add("resolves", "ok", `This computer resolves ${host} to ${list(resolved)}.`);
    if (extra.length > 0) {
      add("resolves", "note", `${list(extra)} isn't in the hosts file, and a program may pick it instead.`, `If that happens, add an entry for that kind of address too, such as: hostedit add ${isIP(extra[0]!) === 6 ? "::1" : "127.0.0.1"} ${host}`);
    }
  } else {
    const now = resolved.length > 0 ? `resolves ${host} to ${list(resolved)}` : `can't resolve ${host}`;
    add("resolves", "problem", `The hosts file says ${list(active.map((l) => l.ip))}, but this computer ${now}.`, FLUSH[platform] ?? null);
  }

  if (proxies === null) {
    add("proxy", "unknown", "Couldn't check whether this computer uses a proxy.");
  } else if (proxies.length > 0) {
    add("proxy", "note", `A proxy is set up in ${list(proxies)}. A proxy can look names up itself and skip your hosts file.`, `If a program goes to the wrong place, add ${host} to the proxy's exceptions.`);
  } else {
    add("proxy", "ok", platform === "linux" ? "No proxy is set in this terminal. Desktop settings weren't checked." : "No proxy is set up.");
  }

  if (wsl) {
    add("wsl", "note", "This is WSL. Programs on the Windows side, including your browser, use the Windows hosts file instead.", "Run hostedit in a Windows terminal too.");
  }
  if (!checks.some((c) => c.status === "problem")) {
    add("browser", "note", "Browsers can keep an old answer, and hostedit can't see inside them or a VPN.", "If only the browser is wrong, restart it. If that doesn't help, turn off its secure DNS setting and any VPN, one at a time.");
  }
  return checks;
}

type Env = Record<string, string | undefined>;

/** The names of proxy variables that apply to this host. Never their values, which can hold passwords. */
export function proxyVariables(host: string, env: Env): string[] {
  const value = (name: string): string => env[name.toLowerCase()] || env[name] || "";
  const skipped = value("NO_PROXY")
    .toLowerCase()
    .split(/[\s,]+/)
    .map((s) => s.replace(/^\*?\./, ""))
    .some((s) => s !== "" && (s === "*" || host === s || host.endsWith(`.${s}`)));
  return skipped ? [] : ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"].filter((name) => value(name) !== "");
}

/** The proxy in the Windows settings, from `reg query`. */
export const windowsProxy = (reg: string): boolean => /^\s*ProxyEnable\s+REG_DWORD\s+0x0*1\s*$/im.test(reg) || /^\s*AutoConfigURL\s+REG_SZ\s+\S/im.test(reg);
/** The proxy in the macOS settings, from `scutil --proxy`. */
export const macProxy = (scutil: string): boolean => /^\s*(HTTP|HTTPS|SOCKS|ProxyAutoConfig)Enable\s*:\s*1\s*$/m.test(scutil);

function findProxies(host: string, env: Env, platform: NodeJS.Platform): string[] | null {
  const found = proxyVariables(host, env);
  if (platform !== "win32" && platform !== "darwin") return found;
  const windows = platform === "win32";
  const settings = windows
    ? spawnSync(win32.join(env["SystemRoot"] ?? "C:\\Windows", "System32", "reg.exe"), ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"], { encoding: "utf8", windowsHide: true })
    : spawnSync("/usr/sbin/scutil", ["--proxy"], { encoding: "utf8" });
  if (settings.status !== 0) return found.length > 0 ? found : null;
  if ((windows ? windowsProxy : macProxy)(settings.stdout)) found.push(windows ? "the Windows settings" : "the macOS settings");
  return found;
}

async function resolveName(host: string, timeout: number): Promise<Pick<Facts, "resolved" | "whyNot">> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer within ${timeout / 1000} seconds`)), timeout)));
  try {
    return { resolved: (await Promise.race([lookup(host, { all: true }), late])).map((a) => a.address) };
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    return code === "ENOTFOUND" ? { resolved: [] } : { resolved: null, whyNot: code ?? message };
  } finally {
    clearTimeout(timer);
  }
}

/** Looks at this computer. `real` is false for a file the system itself doesn't use. */
export async function examine(host: string, doc: Doc, real: boolean, platform: NodeJS.Platform = process.platform, env: Env = process.env): Promise<Check[]> {
  const answer = real ? await resolveName(host, 5000) : { resolved: null, whyNot: "this isn't the file it uses" };
  let wsl = false;
  try {
    wsl = platform === "linux" && /microsoft/i.test(readFileSync("/proc/version", "utf8"));
  } catch {
    // Not every Linux has it, and WSL always does.
  }
  return diagnose({ host, doc, ...answer, proxies: findProxies(host, env, platform), wsl, platform });
}
