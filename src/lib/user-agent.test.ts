import assert from "node:assert/strict";
import { test } from "node:test";
import { maskIp, parseUserAgent } from "./user-agent";

const UA = {
  chromeMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  safariIphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  edgeWin: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0",
  firefoxLinux: "Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0",
  chromeAndroid: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
};

test("user agents read as browser, OS and device kind", () => {
  assert.deepEqual(parseUserAgent(UA.chromeMac), { browser: "Chrome", os: "macOS", kind: "desktop" });
  assert.deepEqual(parseUserAgent(UA.safariIphone), { browser: "Safari", os: "iOS", kind: "phone" });
  assert.deepEqual(parseUserAgent(UA.edgeWin), { browser: "Edge", os: "Windows", kind: "desktop" });
  assert.deepEqual(parseUserAgent(UA.firefoxLinux), { browser: "Firefox", os: "Linux", kind: "desktop" });
  assert.deepEqual(parseUserAgent(UA.chromeAndroid), { browser: "Chrome", os: "Android", kind: "phone" });
  assert.deepEqual(parseUserAgent(null), { browser: "Unknown browser", os: "Unknown OS", kind: "desktop" });
});

test("IPs are masked, junk is dropped", () => {
  assert.equal(maskIp("192.168.1.20"), "192.168.x.x");
  assert.equal(maskIp("::ffff:10.1.2.3"), "10.1.x.x");
  assert.equal(maskIp("2001:db8:85a3::1"), "2001:db8:x:x");
  assert.equal(maskIp("nope"), null);
  assert.equal(maskIp(undefined), null);
});
