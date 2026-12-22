import assert from "node:assert/strict";
import { test } from "node:test";
import { checkFetchUrl, isPrivateAddress } from "./ssrf";

test("private, loopback, link-local and reserved addresses are blocked", () => {
  for (const ip of ["127.0.0.1", "127.255.0.9", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "64:ff9b::a9fe:a9fe", "2002:7f00:1::", "ff02::1", "[::1]", "garbage", "1.2.3"])
    assert.ok(isPrivateAddress(ip), ip);
});

test("public addresses pass", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) assert.ok(!isPrivateAddress(ip), ip);
});

test("checkFetchUrl: http(s), standard ports, no credentials, no private literals", () => {
  assert.ok(checkFetchUrl("https://example.com/a").ok);
  assert.ok(checkFetchUrl("http://example.com:80/a").ok);
  for (const u of ["file:///etc/passwd", "gopher://x", "ftp://example.com", "https://u:p@example.com", "http://example.com:8080", "http://localhost/", "http://foo.localhost/", "http://127.0.0.1/", "http://127.1/", "http://2130706433/", "http://0x7f000001/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://169.254.169.254/latest/meta-data", "nonsense"])
    assert.ok(!checkFetchUrl(u).ok, u);
});

test("W4: local NAT64 and IPv4-translated forms are private", () => {
  for (const ip of ["64:ff9b:1::7f00:1", "64:ff9b:1:ffff::808:808", "::ffff:0:127.0.0.1", "::ffff:0:808:808"]) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ["64:ff9b::808:808", "::ffff:8.8.8.8", "64:ff9b:2::1"]) assert.equal(isPrivateAddress(ip), false, ip);
});
