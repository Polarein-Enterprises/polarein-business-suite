/* The error a server action shows to the person. Its own file so modules that also run in the collab process can throw it. */
import { refusalDigest } from "../lib/refusal";

export class AppError extends Error {
  readonly digest = refusalDigest(this.message); // see lib/refusal.ts
  constructor(public code: "FORBIDDEN" | "NOT_FOUND" | "VALIDATION" | "CONFLICT" | "LIMIT", message: string) {
    super(message);
  }
}
