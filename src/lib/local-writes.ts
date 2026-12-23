/*
 * A cell edit no longer renders the app again, so the pages the browser keeps for Back and Forward don't learn of it.
 * The first Back or Forward after one asks the server again.
 */
let dirty = false;
let listening = false;
let again = () => {};

export function wroteLocally(refresh: () => void) {
  dirty = true;
  again = refresh;
  if (listening) return;
  listening = true;
  window.addEventListener("popstate", () => {
    if (!dirty) return;
    dirty = false;
    // After the router has put the kept page back.
    setTimeout(() => again(), 0);
  });
}
