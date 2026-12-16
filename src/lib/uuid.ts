// crypto.randomUUID only exists in secure contexts (https/localhost); PBS is also opened over plain http on a LAN IP.
export function uuid(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Safety net for every call site, including ones that still call crypto.randomUUID() directly (installed from instrumentation-client.ts).
export function installUuidPolyfill() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID !== "function") (crypto as { randomUUID: () => string }).randomUUID = uuid as never;
}
