/* 7.8 GP-4: what a row of the export list is now, and what can be done with it. Pure. */
export type ExportRow = { status: string; expiresAt: string | null; mine: boolean };

/** A ready export past its time shows as expired before the worker has swept it. */
export const stateOf = (r: ExportRow, now: number) => (r.status === "ready" && r.expiresAt && Date.parse(r.expiresAt) <= now ? "expired" : r.status);
/** Something is still being made: the list keeps refreshing. */
export const isBusy = (rows: readonly ExportRow[]) => rows.some((r) => r.status === "queued" || r.status === "running");
export const canDownload = (r: ExportRow, now: number) => r.mine && stateOf(r, now) === "ready";

export function sizeText(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
