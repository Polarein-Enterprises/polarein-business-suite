/*
 * Client side of WS-6 uploads, for BlockNote's uploadFile option:
 *   uploadFile: (file) => uploadFile(file, pageId)
 * Returns the URL the block shows (/api/files/<id>). Throws an Error with a plain message on failure.
 */
import { MAX_UPLOAD_BYTES } from "./files";

export async function uploadFile(file: File, pageId?: string): Promise<string> {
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
