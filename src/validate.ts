import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import { CliError, EXIT } from "./errors.ts";

const LABEL = /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?$/i;

export function hostProblem(name: string): string | null {
  if (name.length > 253) return "is longer than 253 characters";
  if (isIP(name)) return "is an IP address, not a name";
  if (name.includes("://") || /[/:]/.test(name)) return "should be only the name, with no http://, port or path";
  if (name.includes("*")) return "has a wildcard, and hosts files match exact names only";
  const labels = name.split(".");
  if (/^\d+$/.test(labels.at(-1)!) && labels.length > 1) return "looks like a mistyped IP address";
  if (labels.some((l) => l.length > 63)) return "has a part longer than 63 characters";
  if (!labels.every((l) => LABEL.test(l))) return "is not a valid host name";
  return null;
}

export function requireHost(name: string): string {
  const problem = hostProblem(name);
  if (problem) {
    const ascii = /[^\x00-\x7f]/.test(name) ? domainToASCII(name) : "";
    const hint = ascii && !hostProblem(ascii) ? ` Use its ASCII form: ${ascii}` : "";
    throw new CliError(`"${name}" ${problem}.${hint}`, EXIT.usage);
  }
  return name.toLowerCase();
}

export function requireIp(value: string, platform: NodeJS.Platform = process.platform): string {
  if (!isIP(value)) throw new CliError(`"${value}" is not a valid IPv4 or IPv6 address.`, EXIT.usage);
  if (platform === "win32" && value.includes("%")) {
    throw new CliError("The Windows hosts file can't hold an IPv6 zone such as %eth0.", EXIT.usage);
  }
  return value;
}

export function requireComment(value: string): string {
  // A line break here would let a comment smuggle in a second entry.
  if (/[\x00-\x08\x0a-\x1f\x7f\x85\u2028\u2029]/.test(value)) {
    throw new CliError("A comment has to be a single line of text.", EXIT.usage);
  }
  return value.trim();
}

/** One spelling per address, so ::1 and 0:0:0:0:0:0:0:1 compare equal. */
export function canonicalIp(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const [address, zone] = ip.split("%");
  const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  return zone === undefined ? canonical : `${canonical}%${zone}`;
}

export const sameIp = (a: string, b: string): boolean => canonicalIp(a) === canonicalIp(b);

export function isLoopback(ip: string): boolean {
  return ip.startsWith("127.") || canonicalIp(ip) === "::1";
}

/** Where an address leads, in words. */
export function destination(ip: string): "this computer" | "blocked" | "local network" | "internet" {
  const address = canonicalIp(ip);
  if (address === "0.0.0.0" || address === "::") return "blocked";
  if (isLoopback(ip)) return "this computer";
  if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)) return "local network";
  if (/^(f[cd]|fe[89ab])[0-9a-f]*:/i.test(address)) return "local network";
  return "internet";
}
