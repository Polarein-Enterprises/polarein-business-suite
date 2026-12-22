import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPublicUrl, checkPushEndpoint, isPublicIp, isPushHost } from "./public-host";

test("private, reserved and odd IPv4 forms are refused", () => {
  for (const ip of [
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "100.127.255.255", "127.0.0.1", "127.255.255.254", "169.254.169.254", "172.16.0.1", "172.31.255.255",
    "192.0.0.1", "192.0.2.1", "192.168.1.1", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.9", "224.0.0.1", "239.255.255.255",
    "240.0.0.1", "255.255.255.255",
    "2130706433", "0x7f000001", "0x7f.1", "017700000001", "0177.0.0.1", "127.1", "0", "3232235777", "0xa9fea9fe",
    "::", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::127.0.0.1", "64:ff9b::7f00:1",
    "2002:7f00:1::", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1", "2001:db8::1", "2001::1", "2001:10::1",
    "not-an-ip", "", "1.2.3.4.5", "256.1.1.1", "fe80::1%eth0",
  ]) assert.equal(isPublicIp(ip), false, ip);
});

test("public addresses pass", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "198.17.0.1", "198.20.0.1", "93.184.216.34",
    "::ffff:8.8.8.8", "2606:4700:4700::1111", "2001:4860:4860::8888", "2002:0808:0808::1", "[2606:4700::1]"]) assert.equal(isPublicIp(ip), true, ip);
});

test("URL rules", () => {
  assert.equal(checkPublicUrl("https://example.com/hook?a=1").ok, true);
  assert.equal(checkPublicUrl("https://xn--bcher-kva.example/").ok, true);
  assert.equal(checkPublicUrl("https://bücher.example/").ok, true);
  assert.equal(checkPublicUrl("https://8.8.8.8/x").ok, true);
  for (const u of [
    "http://example.com/", "ftp://example.com/", "https://user:pw@example.com/", "https://user@example.com/", "https://example.com:8443/",
    "https://example.com:80/", "https://localhost/", "https://foo.localhost/", "https://intranet/", "https://printer.local/", "https://a.internal/",
    "https://127.0.0.1/", "https://[::1]/", "https://[::ffff:127.0.0.1]/", "https://2130706433/", "https://0x7f.0.0.1/", "https://0177.0.0.1/",
    "https://169.254.169.254/latest/meta-data", "https://10.0.0.1/", "https://[fe80::1]/", "https://1.2.3.4.5/", "nonsense", "",
  ]) assert.equal(checkPublicUrl(u).ok, false, u);
});

test("push allowlist", () => {
  for (const u of ["https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/Q1",
    "https://wns2-par02p.notify.windows.com/w/?token=1"]) assert.equal(checkPushEndpoint(u).ok, true, u);
  for (const u of ["https://fcm.googleapis.com.evil.test/x", "https://evilfcm.googleapis.com/x", "https://push.apple.com.evil.test/", "https://example.com/",
    "http://fcm.googleapis.com/x", "https://127.0.0.1/", "https://notify.windows.com/x", "https://x.push.apple.com:8443/"]) assert.equal(checkPushEndpoint(u).ok, false, u);
  assert.equal(isPushHost("FCM.googleapis.com."), true);
});
