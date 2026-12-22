import { notFound } from "next/navigation";
import { ClientView } from "@/components/database/ClientView";
import { readClientView } from "@/server/client-views";
import { AppError } from "@/server/pages";
import { getCurrentUser } from "@/server/session";

/** 7.6 AC-10: a table view shared with a client. Anyone who isn't that client (or whose share ended) gets the same not-found page. */
export default async function ClientViewPage({ params }: { params: Promise<{ viewShareId: string }> }) {
  const { viewShareId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(viewShareId)) notFound();
  const initial = await readClientView(await getCurrentUser(), viewShareId).catch((e) => (e instanceof AppError ? null : Promise.reject(e)));
  if (!initial) notFound();
  return <ClientView id={viewShareId} initial={initial} />;
}
