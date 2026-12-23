import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalIp, hostProblem, requireComment, requireHost, requireIp, sameIp } from "../src/validate.ts";

test("accepts ordinary names", () => {
  for (const n of ["api.test", "localhost", "my_host", "3com.example", "xn--bcher-kva.example", "a-b.c"]) assert.equal(hostProblem(n), null, n);
});

test("rejects what a hosts file can't use", () => {
  for (const n of ["", "http://a.test", "a.test:80", "a/b", "*.test", "a b", "-a", "a-", "a..b", "a.", "1.2.3.4", "::1", "127.0.0.300", "a#b", "x".repeat(64), "a\nb"]) {
    assert.notEqual(hostProblem(n), null, n);
  }
});

test("offers the ASCII form of an international name", () => {
  assert.throws(() => requireHost("bücher.example"), /xn--bcher-kva\.example/);
});

test("addresses", () => {
  assert.throws(() => requireIp("127.0.0.01"));
  assert.throws(() => requireIp("fe80::1%eth0", "win32"));
  assert.equal(requireIp("fe80::1%lo0", "darwin"), "fe80::1%lo0");
  assert.equal(canonicalIp("2001:DB8:0:0::1"), "2001:db8::1");
  assert.ok(!sameIp("fe80::1%lo0", "fe80::1"));
});

test("a comment can't bring in a second line", () => {
  assert.throws(() => requireComment("x\n6.6.6.6 bank.example"));
  assert.throws(() => requireComment("x\r6.6.6.6 bank.example"));
});
