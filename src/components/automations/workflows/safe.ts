/* A server action whose request fails throws: turned into a message, so what is on screen stays. */
export const reach = <T,>(p: Promise<T>, failed: string): Promise<T | { ok: false; error: string; problems?: undefined }> => p.catch(() => ({ ok: false as const, error: failed }));
