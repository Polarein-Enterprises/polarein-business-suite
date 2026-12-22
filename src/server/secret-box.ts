/*
 * Secrets at rest (the SMTP password in workspaces.settings): AES-256-GCM with a key derived from APP_SECRET.
 * Sealed form: "v1.<iv>.<tag>.<ciphertext>", base64url parts. A changed APP_SECRET makes old values unreadable
 * (open() throws), so the password has to be entered again.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { assertStrongSecret } from "../lib/secret-check";

const keyOf = (secret: string) => createHash("sha256").update(`pbs:secret-box:${assertStrongSecret("APP_SECRET", secret)}`).digest();

export function seal(plain: string, secret = process.env.APP_SECRET ?? ""): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyOf(secret), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv, c.getAuthTag(), body].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
}

export function open(sealed: string, secret = process.env.APP_SECRET ?? ""): string {
  const [v, iv, tag, body] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || body === undefined) throw new Error("Not a sealed value.");
  const ivBytes = Buffer.from(iv, "base64url");
  const tagBytes = Buffer.from(tag, "base64url");
  if (ivBytes.length !== 12 || tagBytes.length !== 16) throw new Error("Not a sealed value."); // GCM: a short tag would weaken forgery checks
  const d = createDecipheriv("aes-256-gcm", keyOf(secret), ivBytes);
  d.setAuthTag(tagBytes);
  return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
}
