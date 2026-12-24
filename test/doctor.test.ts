import assert from "node:assert/strict";
import { test } from "node:test";
import { diagnose, macProxy, proxyVariables, windowsProxy, type Facts } from "../src/doctor.ts";
import { parse } from "../src/document.ts";

function ask(content: string, facts: Partial<Facts> = {}) {
  const checks = diagnose({ host: "a.test", doc: parse(Buffer.from(content)), resolved: ["10.0.0.1"], proxies: [], wsl: false, platform: "win32", ...facts });
  return { checks, seen: checks.map((c) => `${c.name} ${c.status}`), get: (name: string) => checks.find((c) => c.name === name)! };
}

test("a healthy name, with advice for when only the browser is wrong", () => {
  assert.deepEqual(ask("10.0.0.1 A.TEST\n").seen, ["entry ok", "resolves ok", "proxy ok", "browser note"]);
});

test("a disabled, missing or near-miss entry", () => {
  assert.equal(ask("# 10.0.0.1 a.test\n").get("entry").next, "Turn it on: hostedit enable a.test");
  assert.match(ask("").get("entry").next!, /hostedit add 127\.0\.0\.1 a\.test/);
  const near = ask("10.0.0.9 www.a.test\n").get("entry");
  assert.match(near.message, /www\.a\.test.*exact names/);
  assert.match(near.next!, /add 10\.0\.0\.9 a\.test/);
});

test("an entry whose profile is off", () => {
  const off = "# hostedit:profile staging\n# 10.0.0.1 a.test\n# hostedit:end\n";
  assert.match(ask(off).get("entry").message, /in profile staging, which is off \(line 2\)/);
  assert.equal(ask(off).get("entry").next, "Turn it on: hostedit use staging");
  assert.equal(ask(`${off}# 10.0.0.1 a.test\n`).get("entry").next, "Turn it on: hostedit enable a.test");
});

test("localhost needs no entry where the system knows it", () => {
  assert.equal(ask("", { host: "localhost", resolved: ["::1", "127.0.0.1"] }).get("entry").status, "ok");
  assert.equal(ask("", { host: "localhost", resolved: [] }).get("entry").status, "problem");
  assert.equal(ask("", { host: "notlocalhost", resolved: ["127.0.0.1"] }).get("entry").status, "problem");
});

test("lines that disagree, but not one address of each kind", () => {
  assert.match(ask("10.0.0.1 a.test\n10.0.0.2 a.test\n").get("clash").message, /Line 1 says 10\.0\.0\.1 and line 2 says 10\.0\.0\.2/);
  assert.equal(ask("10.0.0.1 a.test\n::1 a.test\n10.0.0.1 a.test\n").get("clash"), undefined);
});

test("a system that answers something else, or nothing", () => {
  const stale = ask("10.0.0.1 a.test\n", { resolved: ["93.184.216.34"] });
  assert.equal(stale.get("resolves").status, "problem");
  assert.match(stale.get("resolves").next!, /ipconfig \/flushdns/);
  assert.equal(stale.get("browser"), undefined);
  assert.match(ask("10.0.0.1 a.test\n", { resolved: [], platform: "darwin" }).get("resolves").next!, /dscacheutil/);
  // The same IPv6 address in two spellings is the same answer.
  assert.equal(ask("0:0:0:0:0:0:0:1 a.test\n", { resolved: ["::1"] }).get("resolves").status, "ok");
  assert.deepEqual(ask("10.0.0.1 a.test\n", { resolved: ["10.0.0.1", "2001:db8::1"] }).seen.slice(1, 3), ["resolves ok", "resolves note"]);
});

test("what couldn't be checked is never called fine", () => {
  const blind = ask("10.0.0.1 a.test\n", { resolved: null, whyNot: "no answer", proxies: null });
  assert.deepEqual([blind.get("resolves").status, blind.get("proxy").status], ["unknown", "unknown"]);
});

test("proxies and WSL are pointed out", () => {
  assert.match(ask("10.0.0.1 a.test\n", { proxies: ["HTTP_PROXY"] }).get("proxy").message, /HTTP_PROXY/);
  assert.equal(ask("10.0.0.1 a.test\n", { wsl: true }).get("wsl").status, "note");
});

test("finds proxy settings without showing passwords", () => {
  assert.deepEqual(proxyVariables("a.test", { https_proxy: "http://me:secret@proxy:80" }), ["HTTPS_PROXY"]);
  for (const NO_PROXY of ["a.test", ".test", "*.test", "x, test", "*"]) assert.deepEqual(proxyVariables("a.test", { HTTP_PROXY: "p", NO_PROXY }), [], NO_PROXY);
  assert.deepEqual(proxyVariables("a.test", { HTTP_PROXY: "p", NO_PROXY: "b.test,est" }), ["HTTP_PROXY"]);
  assert.ok(windowsProxy("    ProxyEnable    REG_DWORD    0x1\r\n"));
  assert.ok(windowsProxy("    AutoConfigURL    REG_SZ    http://pac\r\n"));
  assert.ok(!windowsProxy("    ProxyEnable    REG_DWORD    0x0\r\n    ProxyServer    REG_SZ    p:80\r\n"));
  assert.ok(macProxy("  HTTPSEnable : 1\n") && !macProxy("  HTTPEnable : 0\n  FTPPassive : 1\n"));
});
