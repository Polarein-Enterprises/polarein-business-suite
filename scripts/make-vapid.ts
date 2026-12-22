/* Prints a VAPID key pair for .env (7.7 SN-6). Prints only; writes nothing. Run: pnpm exec tsx scripts/make-vapid.ts */
import { createECDH } from "node:crypto";

const e = createECDH("prime256v1");
e.generateKeys();
console.log(`VAPID_PUBLIC_KEY=${e.getPublicKey().toString("base64url")}`);
console.log(`VAPID_PRIVATE_KEY=${e.getPrivateKey().toString("base64url")}`);
console.log("VAPID_SUBJECT=mailto:you@your-domain.example   # replace with an address push services can reach");
console.error("Paste these into .env. Keep the private key secret; never commit it.");
