/*
 * 7.7 SN-6: the service worker, served at /sw.js with scope "/", never cached. It shows the notification from the push payload
 * (title and body only; no content ever travels) and opens `url` only when it is a same-origin path.
 */
const SW = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (event) => {
  let p = {};
  try { p = event.data ? event.data.json() : {}; } catch { p = {}; }
  const title = typeof p.title === "string" ? p.title.slice(0, 80) : "Polarein";
  const body = typeof p.body === "string" ? p.body.slice(0, 200) : "";
  const url = typeof p.url === "string" && /^\\/(?![\\/\\\\])/.test(p.url) ? p.url : "/inbox";
  event.waitUntil(self.registration.showNotification(title, { body, tag: typeof p.n === "string" ? p.n : undefined, icon: "/icon.svg", data: { url } }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = event.notification.data && event.notification.data.url;
  const target = typeof raw === "string" && /^\\/(?![\\/\\\\])/.test(raw) ? raw : "/inbox";
  event.waitUntil((async () => {
    const url = new URL(target, self.location.origin);
    if (url.origin !== self.location.origin) return;
    for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
      if (new URL(c.url).origin === url.origin && "focus" in c) { await c.focus(); if ("navigate" in c) await c.navigate(url.href); return; }
    }
    await self.clients.openWindow(url.href);
  })());
});
`;

export function GET() {
  return new Response(SW, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Service-Worker-Allowed": "/",
      "Cache-Control": "no-store",
    },
  });
}
