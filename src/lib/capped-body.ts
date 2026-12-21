/*
 * Reads a request body through capStream (src/lib/forms.ts), so a chunked upload with no (or a lying) Content-Length
 * can't make the server buffer more than `max` bytes. Routes authenticate first, then call these.
 * No "server-only" import: the node:tests load it.
 */
import { capStream, TooLargeError } from "./forms";

/** True when `e` is the cap being hit (the stream wraps it in a TypeError's cause when read through Response). */
export const isTooLarge = (e: unknown) => e instanceof TooLargeError || (e as { cause?: unknown } | null)?.cause instanceof TooLargeError;

const capped = (request: Request, max: number) => new Response(request.body ? capStream(request.body, max) : null, { headers: { "content-type": request.headers.get("content-type") ?? "" } });

/** The body's bytes; throws TooLargeError past `max`. */
export async function cappedBytes(request: Request, max: number): Promise<Uint8Array> {
  try {
    return new Uint8Array(await capped(request, max).arrayBuffer());
  } catch (e) {
    throw isTooLarge(e) ? new TooLargeError("The upload is too large.") : e;
  }
}

/** The body as multipart FormData; throws TooLargeError past `max`, any other error when it isn't readable. */
export async function cappedForm(request: Request, max: number): Promise<FormData> {
  try {
    return await capped(request, max).formData();
  } catch (e) {
    throw isTooLarge(e) ? new TooLargeError("The upload is too large.") : e;
  }
}
