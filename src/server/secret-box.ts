/*
 * Secrets at rest (the SMTP password in workspaces.settings): AES-256-GCM with a key derived from APP_SECRET.
 * Sealed form: "v1.<iv>.<tag>.<ciphertext>", base64url parts. A changed APP_SECRET makes old values unreadable
 * (open() throws), so the password has to be entered again.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const keyOf = (secret: string) => {
  if (!secret || secret.length < 32) throw new Error("APP_SECRET is missing or shorter than 32 characters. Generate one with: openssl rand -hex 32");
  return createHash("sha256").update(`pbs:secret-box:${secret}`).digest();
};

export function seal(plain: string, secret = process.env.APP_SECRET ?? ""): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyOf(secret), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv, c.getAuthTag(), body].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
}

export function open(sealed: string, secret = process.env.APP_SECRET ?? ""): string {
  const [v, iv, tag, body] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || body === undefined) throw new Error("Not a sealed value.");
  const d = createDecipheriv("aes-256-gcm", keyOf(secret), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
}
