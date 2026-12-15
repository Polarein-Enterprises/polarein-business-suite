import { InboxList } from "@/components/editor/InboxList";
import { listNotifications } from "@/server/editor-actions";

export const metadata = { title: "Inbox" };

/** 7.7 Inbox (docs/inbox-design.md): mentions, comments, things sent to me, reminders and meeting alerts. */
export default async function InboxPage() {
  const items = await listNotifications();
  return (
    <div className="max-w-3xl">
      <InboxList items={items.map((i) => ({ ...i, createdAt: i.createdAt.toISOString(), readAt: i.readAt?.toISOString() ?? null, archivedAt: i.archivedAt?.toISOString() ?? null }))} />
    </div>
  );
}
