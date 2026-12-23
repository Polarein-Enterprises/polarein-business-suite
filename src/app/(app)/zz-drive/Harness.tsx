"use client";
// DEV ONLY (never committed): the Drive picker against an in-browser fake Drive.
import { useState } from "react";
import { DrivePicker, type PickerApi, type Picked } from "@/components/drive/DrivePicker";
import { Button } from "@/components/ui/Button";
import type { DriveItem } from "@/lib/drive";

const F = "application/vnd.google-apps.folder";
const mk = (id: string, name: string, mime = "application/pdf", extra: Partial<DriveItem> = {}): DriveItem => ({ id, name, mimeType: mime, isFolder: mime === F, modifiedAt: "2026-12-01T10:00:00Z", size: 2048, driveId: null, shortcut: false, unavailable: false, canAddChildren: true, webViewLink: null, ...extra });
const kids: Record<string, DriveItem[]> = {
  root: [mk("clients", "Clients", F), mk("ops", "Operations", F), mk("sc", "Shortcut to nowhere", F, { shortcut: true, unavailable: true }), ...Array.from({ length: 60 }, (_, i) => mk(`r${i}`, `Brief ${i + 1}`, i % 3 ? "application/vnd.google-apps.document" : "image/png"))],
  clients: [mk("vareeka", "Vareeka", F), mk("c1", "Proposal.pdf"), mk("c2", "Budget", "application/vnd.google-apps.spreadsheet")],
  shared: [mk("sh1", "Shared plan", "application/vnd.google-apps.presentation"), mk("sh2", "Team folder", F)],
};
let deny = false;
let mode: "ok" | "none" | "scope" | "reconnect" | "busy" = "ok";
const wait = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 400));
const api: PickerApi = {
  roots: async () => (mode === "none" ? wait({ ok: false as const, error: "Connect Google to use Drive.", code: "NOT_CONNECTED" }) : mode === "scope" ? wait({ ok: false as const, error: "x", code: "SCOPE_MISSING" }) : mode === "reconnect" ? wait({ ok: false as const, error: "x", code: "NEEDS_RECONNECT" }) : wait({ ok: true as const, data: { myDrive: { id: "root", name: "My Drive", canAddChildren: true }, sharedDrives: [{ id: "sd1", name: "Team drive", canAddChildren: true }], recent: [{ id: "clients", driveId: null, name: "Clients", path: "My Drive / Clients" }] } })),
  folder: async ({ folderId, cursor }) => {
    if (mode === "busy") return wait({ ok: false as const, error: "Google is busy. Try again in a moment.", code: "GOOGLE_UNAVAILABLE" });
    const all = kids[folderId] ?? (folderId === "sd1" ? [mk("sdf", "Contracts", F)] : []);
    const at = Number(cursor ?? 0);
    return wait({ ok: true as const, data: { items: all.slice(at, at + 50), next: at + 50 < all.length ? String(at + 50) : null } });
  },
  search: async ({ text }) => wait({ ok: true as const, data: { items: Object.values(kids).flat().filter((i) => i.name.toLowerCase().includes(text.toLowerCase())), next: null } }),
  ancestors: async (id) => wait({ ok: true as const, data: [{ id: "root", name: "My Drive" }, { id, name: id }] }),
  newFolder: async (_p, name) => wait({ ok: true as const, data: mk(`n-${name}`, name, F) }),
  resolve: async () => wait({ ok: true as const, data: { source: "page" as const, folderId: "clients", driveId: null, name: "Clients", path: "My Drive / Clients", fromPageId: null, teamspaceId: null, access: deny ? ("no_access" as const) : ("open" as const) } }),
  chose: async () => ({ ok: true as const, data: null }),
};
export function Harness() {
  const [open, setOpen] = useState(false);
  const [m, setM] = useState<"file" | "folder" | "any">("file");
  const [pg, setPg] = useState<string | null>(null);
  const [got, setGot] = useState<Picked | null>(null);
  return (
    <div className="flex flex-col gap-3 p-6">
      {(["ok", "none", "scope", "reconnect", "busy"] as const).map((x) => (
        <Button key={x} variant="secondary" onClick={() => ((mode = x), (deny = false), setPg(null), setM("file"), setOpen(true))}>
          file · {x}
        </Button>
      ))}
      <Button variant="secondary" onClick={() => ((mode = "ok"), setM("folder"), setOpen(true))}>folder · ok</Button>
      <Button variant="secondary" onClick={() => ((mode = "ok"), (deny = false), setM("file"), setOpen(true), setPg("p"))}>file · default</Button>
      <Button variant="secondary" onClick={() => ((mode = "ok"), (deny = true), setM("file"), setOpen(true), setPg("p"))}>file · denied</Button>
      <pre data-testid="got">{got ? JSON.stringify(got) : "nothing picked"}</pre>
      <DrivePicker open={open} onOpenChange={setOpen} mode={m} onPick={setGot} api={api} pageId={pg} />
    </div>
  );
}
