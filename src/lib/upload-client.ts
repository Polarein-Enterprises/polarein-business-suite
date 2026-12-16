/*
 * Client side of WS-6 uploads, for BlockNote's uploadFile option:
 *   uploadFile: (file) => uploadFile(file, pageId)
 * Returns the URL the block shows (/api/files/<id>). Throws an Error with a plain message on failure.
 */
import { MAX_UPLOAD_BYTES } from "./files";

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

export async function uploadFile(file: File, pageId?: string): Promise<string> {
  try {
    return await send(file, pageId);
  } catch (e) {
    notice(e instanceof Error ? e.message : "Couldn't upload the file.");
    throw e;
  }
}

async function send(file: File, pageId?: string): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error(`Files can be up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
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
