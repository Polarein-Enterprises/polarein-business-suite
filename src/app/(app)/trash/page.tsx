import { listTrash } from "@/server/pages";
import { getCurrentUser } from "@/server/session";
import { TrashList } from "./TrashList";

export const metadata = { title: "Trash" };

export default async function TrashPage() {
  const rows = await listTrash(await getCurrentUser());
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <h1 className="text-title font-semibold">Trash</h1>
      {rows.length ? <TrashList rows={rows.map((r) => ({ ...r, deletedAt: r.deletedAt!.toISOString() }))} /> : <p className="text-base text-ink-3">Trash is empty.</p>}
    </div>
  );
}
