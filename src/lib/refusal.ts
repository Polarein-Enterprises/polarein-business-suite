/*
 * How a refusal thrown by a server action reaches the person. In production React drops the message of a thrown error and
 * keeps only its `digest`, and Next leaves a digest that is already set. So the errors whose sentence is written for people
 * carry it there; every other error shows the screen's own general sentence. Never give one to a message built from another
 * error, a database or provider answer, or a name the reader may not see: the digest is public.
 */
const MARK = "PBS_REFUSAL:"; // Next's own digests are NEXT_…, BAILOUT_…, DYNAMIC_… or digits
const MAX = 1000;

export const refusalDigest = (sentence: string) => MARK + [...sentence].slice(0, MAX).join("");

/** The words to show for a caught error. The only place that reads a digest. */
export function errorText(e: unknown, fallback: string): string {
  const { digest, message } = (e ?? {}) as { digest?: unknown; message?: unknown };
  // A digest means the server threw it: only a marked one is meant for the person. Without one it was thrown here.
  if (typeof digest === "string") return digest.startsWith(MARK) ? digest.slice(MARK.length) || fallback : fallback;
  return typeof message === "string" && message ? message : fallback;
}

/**
 * The message of a plain `Error` our own checks threw (a cell value, a zip), to be put in a refusal. Anything else (a
 * database error, a bug) is thrown on as it is, so its text is never shown.
 */
export function ownSentence(e: unknown): string {
  if (e instanceof Error && Object.getPrototypeOf(e) === Error.prototype && !("code" in e)) return e.message;
  throw e;
}
