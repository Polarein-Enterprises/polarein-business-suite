/*
 * Client side of WS-6 uploads, for BlockNote's uploadFile option:
 *   uploadFile: (file) => uploadFile(file, pageId)
 * Returns the URL the block shows (/api/files/<id>). Throws an Error with a plain message on failure.
 */
import { MAX_UPLOAD_BYTES } from "./files";
import { errorText } from "@/lib/refusal";

/** BlockNote's panel only says "Upload failed", so the real reason (size limit, no access) is shown as a short notice too. */
function notice(text: string) {
  if (typeof document === "undefined") return;
  const el = document.createElement("div");
  el.setAttribute("role", "alert");
  el.textContent = text;
  el.style.cssText = "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:100;max-width:90vw;padding:10px 16px;border-radius:10px;background:var(--surface-overlay,#222);color:var(--ink,#fff);box-shadow:0 8px 24px rgba(0,0,0,.35);font-size:14px";
  document.body.append(el);
  setTimeout(() => el.remove(), 5000);
}

/** Files just saved to Drive, by file id, so the file block that shows one can turn into a Drive card (7.5 GW-3). */
export const driveSaved = new Map<string, { linkId: string; name: string }>();

type Dest = { kind: "app" } | { kind: "drive"; folderId: string; folderName: string };
class Cancelled extends Error {}
/** One answer per drop: every file of the batch joins the same pending question, and the answer is reused for 3 s after the last upload. */
const asked = new Map<string, { answer: Promise<Dest>; until: number }>();

async function chooseDestination(pageId: string): Promise<Dest> {
  const { googleConnected } = await import("@/components/drive/google-connected"); // never connected: straight to the app, no server round trip
  if (!(await googleConnected())) return { kind: "app" };
  const known = asked.get(pageId);
  if (known && known.until > Date.now()) return known.answer;
  const answer = (async (): Promise<Dest> => {
    const { uploadDestinationOptions } = await import("@/server/drive-upload-actions");
    const r = await uploadDestinationOptions(pageId).catch(() => null);
    if (!r?.ok || !r.data.canDrive) return { kind: "app" }; // clients, or no Google: nothing to ask
    const { askUploadDestination } = await import("@/components/drive/UploadDestinationDialog"); // lazy: no import cycle with the table cells
    const d = await askUploadDestination(r.data, pageId);
    if (!d) throw new Cancelled("Upload cancelled.");
    return d;
  })();
  const entry = { answer, until: Date.now() + 60_000 };
  asked.set(pageId, entry);
  answer.catch(() => asked.delete(pageId)); // a cancelled drop asks again next time
  return answer;
}

let saving = 0;
function status(text: string, ms: number) {
  if (typeof document === "undefined") return;
  document.getElementById("pbs-upload-status")?.remove();
  const el = document.createElement("div");
  el.id = "pbs-upload-status";
  el.setAttribute("role", "status");
  el.textContent = text;
  el.style.cssText = "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:100;max-width:90vw;padding:10px 16px;border-radius:10px;background:var(--surface-overlay,#222);color:var(--ink,#fff);box-shadow:0 8px 24px rgba(0,0,0,.35);font-size:14px";
  document.body.append(el);
  if (ms) setTimeout(() => el.remove(), ms);
}

/** `ask`: offer Save to app or Save to Drive first (editor, comments, table files). Avatars, covers and the like never ask. */
export async function uploadFile(file: File, pageId?: string, o: { ask?: boolean } = {}): Promise<string> {
  try {
    const dest: Dest = o.ask && pageId ? await chooseDestination(pageId) : { kind: "app" };
    if (dest.kind === "app") return await send(file, pageId);
    try {
      return await sendToDrive(file, pageId!, dest);
    } finally {
      const e = asked.get(pageId!);
      if (e) e.until = Date.now() + 3000;
    }
  } catch (e) {
    if (!(e instanceof Cancelled)) notice(errorText(e, "Couldn't upload the file."));
    throw e;
  }
}

/** Straight into a known Drive folder (the folder block's Upload here): no destination question. Returns the file's /api/files url. */
export async function uploadToDriveFolder(file: File, pageId: string, folder: { id: string; name: string }): Promise<string> {
  try {
    return await sendToDrive(file, pageId, { kind: "drive", folderId: folder.id, folderName: folder.name });
  } catch (e) {
    notice(errorText(e, "Couldn't upload the file."));
    throw e;
  }
}

/** This organisation's upload limit; the built-in 25 MB when it can't be asked. */
export async function uploadLimitMb(): Promise<number> {
  const r = await fetch("/api/files").then((x) => (x.ok ? (x.json() as Promise<{ maxMb?: number }>) : null)).catch(() => null);
  return r?.maxMb ?? MAX_UPLOAD_BYTES / 1024 / 1024;
}

/** Refuses before any byte is sent. Under the built-in 25 MB the server decides; above it, ask what this organisation allows. */
export async function checkUploadSize(size: number, images = false): Promise<void> {
  if (size <= MAX_UPLOAD_BYTES) return;
  const mb = await uploadLimitMb();
  if (size > mb * 1024 * 1024) throw new Error(images ? `Images can be up to ${mb} MB.` : `Files can be up to ${mb} MB.`);
}

async function sendToDrive(file: File, pageId: string, dest: Extract<Dest, { kind: "drive" }>): Promise<string> {
  await checkUploadSize(file.size); // before any byte is sent
  saving++;
  status(`Saving ${saving > 1 ? `${saving} files ` : ""}to Drive...`, 0);
  try {
    let res: Response;
    try {
      res = await fetch(`/api/drive/upload?${new URLSearchParams({ pageId, folderId: dest.folderId })}`, { method: "POST", headers: { "x-pbs-name": encodeURIComponent(file.name), "x-pbs-size": String(file.size), "content-type": file.type || "application/octet-stream" }, body: file });
    } catch {
      throw new Error("Couldn't upload the file. Check your connection and try again.");
    }
    const data = (await res.json().catch(() => null)) as { id?: string; url?: string; linkId?: string; name?: string; folderName?: string; error?: string } | null;
    if (!res.ok || !data?.url || !data.id || !data.linkId) throw new Error(data?.error ?? "Couldn't save the file to Drive. Try again.");
    driveSaved.set(data.id, { linkId: data.linkId, name: data.name ?? file.name });
    status(`Saved to Drive: ${data.folderName ?? dest.folderName}`, 3000);
    return data.url;
  } finally {
    saving--;
    if (saving > 0) status(`Saving ${saving > 1 ? `${saving} files ` : ""}to Drive...`, 0);
    else if (document.getElementById("pbs-upload-status")?.textContent?.startsWith("Saving")) document.getElementById("pbs-upload-status")?.remove();
  }
}

async function send(file: File, pageId?: string): Promise<string> {
  await checkUploadSize(file.size);
  const body = new FormData();
  body.append("file", file);
  if (pageId) body.append("pageId", pageId);
  let res: Response;
  try {
    res = await fetch("/api/files", { method: "POST", body });
  } catch {
    throw new Error("Couldn't upload the file. Check your connection and try again.");
  }
  const data = (await res.json().catch(() => null)) as { url?: string; error?: string } | null;
  if (!res.ok || !data?.url) throw new Error(data?.error ?? "Couldn't upload the file. Try again.");
  return data.url;
}
