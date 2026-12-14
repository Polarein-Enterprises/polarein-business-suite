import { InboxList } from "@/components/editor/InboxList";
import { listNotifications } from "@/server/editor-actions";

export const metadata = { title: "Inbox" };

/** 7.7 Inbox, first slice: mention notifications (WS-7) with read and unread. */
export default async function InboxPage() {
  const items = await listNotifications();
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <h1 className="text-title font-semibold">Inbox</h1>
      <InboxList items={items.map((i) => ({ ...i, createdAt: i.createdAt.toISOString(), readAt: i.readAt?.toISOString() ?? null }))} />
    </div>
  );
}
