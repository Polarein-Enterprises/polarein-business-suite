/** Where app uploads live and how a stored file's key is made. No "server-only": the collab process and tsx tests load it. */
import path from "node:path";

export const uploadDir = () => path.resolve(process.env.UPLOAD_DIR || path.join(process.cwd(), "uploads"));
export const storageKeyFor = (id: string, d = new Date()) => `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${id}`;
